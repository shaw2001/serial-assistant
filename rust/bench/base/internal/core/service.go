package core

import (
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"sync"
	"time"
)

var idPattern = regexp.MustCompile(`^session-[a-zA-Z0-9-]{1,64}$`)
var pathPattern = regexp.MustCompile(`(?i)^(COM[0-9]+|\\\\\.\\COM[0-9]+|/dev/[a-zA-Z0-9_./-]+)$`)

type Options struct {
	Path     string  `json:"path"`
	BaudRate int     `json:"baudRate"`
	DataBits int     `json:"dataBits"`
	Parity   string  `json:"parity"`
	StopBits float64 `json:"stopBits"`
	Flow     string  `json:"flow"`
	Capture  bool    `json:"capture"`
	// Kind is "" or "serial" for a serial port, "rtt" for a J-Link RTT session.
	Kind string      `json:"kind,omitempty"`
	RTT  *RTTOptions `json:"rtt,omitempty"`
}

var rttLabelPattern = regexp.MustCompile(`^[^\x00-\x1f\x7f]{1,80}$`)

func (o Options) IsRTT() bool { return o.Kind == "rtt" }

func (o Options) Validate() error {
	if o.Kind != "" && !oneOf(o.Kind, "serial", "rtt") {
		return errors.New("连接类型无效。")
	}
	if o.IsRTT() {
		if o.RTT == nil {
			return errors.New("缺少 J-Link RTT 设置。")
		}
		if !rttLabelPattern.MatchString(o.Path) {
			return errors.New("J-Link RTT 会话名称无效。")
		}
		return o.RTT.Validate()
	}
	if len(o.Path) > 256 || strings.Contains(o.Path, "..") || !pathPattern.MatchString(o.Path) {
		return errors.New("请输入有效的串口名称，如 COM5。")
	}
	if o.BaudRate < 1 || o.BaudRate > 12000000 {
		return errors.New("波特率应为 1–12000000 的整数。")
	}
	if o.DataBits < 5 || o.DataBits > 8 || !oneOf(o.Parity, "none", "even", "odd", "mark", "space") || !oneOf(o.Flow, "none", "rtscts", "xonxoff") || (o.StopBits != 1 && o.StopBits != 1.5 && o.StopBits != 2) {
		return errors.New("串口参数无效。")
	}
	return nil
}

type Port interface {
	Read([]byte) (int, error)
	Write([]byte) (int, error)
	Drain() error
	Close() error
}
type Record struct {
	Type           string `json:"type"`
	Seq            uint64 `json:"seq"`
	Time           string `json:"time"`
	TimezoneOffset int    `json:"timezoneOffset"`
	MonotonicMs    int64  `json:"monotonicMs"`
	Direction      string `json:"direction"`
	Length         int    `json:"length"`
	DataBase64     string `json:"dataBase64"`
	Text           string `json:"text,omitempty"`
}
type Event struct {
	Type   string  `json:"type"`
	ID     string  `json:"id"`
	Record *Record `json:"record,omitempty"`
	Text   string  `json:"text,omitempty"`
}
type periodic struct {
	interval, count, skipped int
	cancel                   chan struct{}
}
type session struct {
	op                                        sync.Mutex
	send                                      sync.Mutex
	id, status                                string
	options                                   Options
	port                                      Port
	generation                                uint64
	records                                   []historyEntry
	rxBudget                                  rxBudget
	historyShared                             bool
	cacheBytes                                int
	history                                   []historyEntry
	historyBytes                              int
	historyTrimmed                            uint64
	rx, tx, seq, errors, trimmed, viewDropped uint64
	started                                   time.Time
	journal                                   *Journal
	archivedWritten, archivedDropped          uint64
	archivedFiles                             []string
	archivedError                             error
	periodic                                  *periodic
	capture                                   bool
	// Driver-level receive health (Windows ClearCommError / SetupComm).
	overruns, frameErrors, parityErrors uint64
	inQueueMax, rxQueue, txQueue        uint32
	lastCommNotice                      time.Time
}

// commStats is implemented by ports that can report driver line/queue errors
// (Windows ClearCommError). errs uses the CE_* bits.
type commStats interface {
	CommStatus() (errs uint32, inQueue uint32, err error)
}

// queueSizer reports the driver queue sizes accepted at open (SetupComm).
type queueSizer interface{ QueueSizes() (in, out uint32) }

const (
	ceRxOver   = 0x0001
	ceOverrun  = 0x0002
	ceRxParity = 0x0004
	ceFrame    = 0x0008
)

// Receive pipeline sizes: the reader goroutine only reads (64 KiB per call)
// and hands chunks to the processor through rxQueueChunks slots, so a read is
// always pending while records are being stored/emitted.
const (
	rxReadSize    = 64 * 1024
	rxQueueChunks = 4096
	rxCharge      = 4096
	rxQueueBytes  = 16 * 1024 * 1024
)

// One producer and one consumer per port generation. Keep the full slot
// budget for tiny reads, but charge large chunks in 4 KiB units. A slow
// processor applies backpressure rather than discarding incoming bytes.
type rxBudget chan struct{}

func (b rxBudget) reserve(n int) {
	for ; n > 0; n -= rxCharge {
		b <- struct{}{}
	}
}
func (b rxBudget) release(n int) {
	for ; n > 0; n -= rxCharge {
		<-b
	}
}

// The display cache (records) mirrors what the log pane can hold. The history
// is separate: it keeps every record of the session, independent of the “落盘”
// toggle and of 清屏, so 保存日志 always has the complete received data.
const (
	cacheMaxRecords = 50000
	cacheMaxBytes   = 64 * 1024 * 1024
)

// historyMaxBytes bounds the full-session history (payload plus per-record
// overhead). Beyond it the oldest records are dropped and counted; a session
// that needs more can turn on 落盘, whose files are merged into the export.
var historyMaxBytes = 256 * 1024 * 1024

// historyEntry is a compact copy of a Record: raw bytes instead of base64.
type historyEntry struct {
	rec  Record // DataBase64 left empty
	data []byte
}

func (h historyEntry) record() Record {
	r := h.rec
	r.DataBase64 = base64.StdEncoding.EncodeToString(h.data)
	return r
}

func historyCost(data []byte, r Record) int { return len(data) + len(r.Text) + len(r.Time) + 160 }

type Service struct {
	mu         sync.Mutex
	sessions   map[string]*session
	events     []Event
	eventBytes int
	directory  string
	OpenPort   func(Options) (Port, error)
}

func NewService(dir string, open func(Options) (Port, error)) *Service {
	return &Service{sessions: map[string]*session{}, events: []Event{}, directory: dir, OpenPort: open}
}
func (s *Service) get(id string) (*session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	x := s.sessions[id]
	if x == nil {
		return nil, errors.New("串口会话不存在。")
	}
	return x, nil
}
func (s *Service) emitLocked(e Event) {
	n := 256 + len(e.ID) + len(e.Text)
	if e.Record != nil {
		n += len(e.Record.DataBase64) + len(e.Record.Text)
	}
	if s.eventBytes+n > 4*1024*1024 || len(s.events) >= 20000 {
		if x := s.sessions[e.ID]; x != nil && e.Record != nil {
			x.viewDropped += uint64(e.Record.Length)
		}
		return
	}
	s.events = append(s.events, e)
	s.eventBytes += n
}
func (s *Service) recordLocked(x *session, direction string, data []byte, text string) {
	s.recordOwnedLocked(x, direction, append([]byte(nil), data...), base64.StdEncoding.EncodeToString(data), text)
}

// recordOwnedLocked stores a record whose data slice is owned by the caller
// (never modified afterwards) and whose base64 was computed outside the lock.
func (s *Service) recordOwnedLocked(x *session, direction string, data []byte, b64 string, text string) {
	x.seq++
	now := time.Now()
	_, zone := now.Zone()
	r := Record{Type: "record", Seq: x.seq, Time: now.Format(time.RFC3339Nano), TimezoneOffset: zone / 60, MonotonicMs: time.Since(x.started).Milliseconds(), Direction: direction, Length: len(data), DataBase64: b64, Text: text}
	// Both caches refer to the same immutable payload. Only transient events
	// and the individual record being exported need a base64 copy.
	h := historyEntry{rec: r, data: data}
	h.rec.DataBase64 = ""
	x.records = append(x.records, h)
	x.cacheBytes += len(data) + len(text) + 256
	if len(x.history) == cap(x.history) { // append reallocates
		x.historyShared = false
	}
	x.history = append(x.history, h)
	x.historyBytes += historyCost(h.data, h.rec)
	for len(x.history) > 1 && x.historyBytes > historyMaxBytes {
		x.historyBytes -= historyCost(x.history[0].data, x.history[0].rec)
		// Reslicing alone pins evicted payloads. Exports have an O(1)
		// immutable snapshot, so detach its headers before the first trim.
		if x.historyShared {
			x.history = append([]historyEntry(nil), x.history[1:]...)
			x.historyShared = false
		} else {
			x.history[0] = historyEntry{}
			x.history = x.history[1:]
		}
		x.historyTrimmed++
	}
	for len(x.records) > cacheMaxRecords || x.cacheBytes > cacheMaxBytes {
		a := x.records[0].rec
		x.records[0] = historyEntry{}
		x.records = x.records[1:]
		x.cacheBytes -= a.Length + len(a.Text) + 256
		x.trimmed++
	}
	if direction == "RX" {
		x.rx += uint64(len(data))
	}
	if direction == "TX" {
		x.tx += uint64(len(data))
	}
	if x.capture && x.journal != nil {
		x.journal.Append(r)
	}
	s.emitLocked(Event{Type: "record", ID: x.id, Record: &r})
}

// Keep only the metadata needed for export after a rotation. Repeated
// empty exports must not retain an ever-growing list of closed journals.
func (x *session) archiveLocked(j *Journal) {
	written, dropped, err, files := j.Stats()
	x.archivedWritten += written
	x.archivedDropped += dropped
	x.archivedFiles = append(x.archivedFiles, files...)
	if x.archivedError == nil {
		x.archivedError = err
	}
}

func (s *Service) snapshotLocked(x *session) map[string]any {
	recorded, dropped := x.archivedWritten, x.archivedDropped
	files := append([]string{}, x.archivedFiles...)
	if x.journal != nil {
		n, d, e, f := x.journal.Stats()
		recorded += n
		dropped += d
		files = append(files, f...)
		if e != nil && x.capture {
			x.capture = false
			x.errors++
			s.emitLocked(Event{Type: "warning", ID: x.id, Text: "会话记录失败：" + e.Error()})
		}
	}
	var p any
	if x.periodic != nil {
		p = map[string]any{"interval": x.periodic.interval, "count": x.periodic.count, "skipped": x.periodic.skipped}
	}
	return map[string]any{"id": x.id, "path": x.options.Path, "baudRate": x.options.BaudRate, "config": x.options, "status": x.status, "rx": x.rx, "tx": x.tx, "errors": x.errors, "trimmed": x.trimmed, "viewDropped": x.viewDropped, "captureDropped": dropped, "capture": x.capture, "recorded": recorded, "logFiles": files, "periodic": p, "history": len(x.history), "historyTrimmed": x.historyTrimmed, "overruns": x.overruns, "frameErrors": x.frameErrors, "parityErrors": x.parityErrors, "inQueueMax": x.inQueueMax, "rxQueue": x.rxQueue, "txQueue": x.txQueue}
}
func (s *Service) Snapshot(id string) (any, error) {
	x, e := s.get(id)
	if e != nil {
		return nil, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.snapshotLocked(x), nil
}

// MemoryStats intentionally excludes payloads, device identities and paths.
// Cache and history share raw data: their logical budgets must not be summed.
type MemoryStats struct {
	Connected, QueueCharge, EventBytes, CacheBytes, HistoryBytes int
	ViewDropped, HistoryTrimmed                                  uint64
}

func (s *Service) MemoryStats() MemoryStats {
	s.mu.Lock()
	defer s.mu.Unlock()
	m := MemoryStats{EventBytes: s.eventBytes}
	for _, x := range s.sessions {
		if x.status == "connected" {
			m.Connected++
		}
		m.QueueCharge += len(x.rxBudget) * rxCharge
		m.CacheBytes += x.cacheBytes
		m.HistoryBytes += x.historyBytes
		m.ViewDropped += x.viewDropped
		m.HistoryTrimmed += x.historyTrimmed
	}
	return m
}

func (s *Service) Batch() any {
	s.mu.Lock()
	defer s.mu.Unlock()
	states := []any{}
	for _, x := range s.sessions {
		states = append(states, s.snapshotLocked(x))
	}
	events := s.events
	s.events = []Event{}
	s.eventBytes = 0
	return map[string]any{"events": events, "states": states}
}
func (s *Service) Open(id string, o Options) (any, error) {
	if !idPattern.MatchString(id) {
		return nil, errors.New("无效的会话标识。")
	}
	if e := o.Validate(); e != nil {
		return nil, e
	}
	s.mu.Lock()
	x := s.sessions[id]
	if x == nil {
		if len(s.sessions) >= 4 {
			s.mu.Unlock()
			return nil, errors.New("最多支持 4 个串口会话。")
		}
		x = &session{id: id, status: "disconnected", started: time.Now()}
		s.sessions[id] = x
	}
	s.mu.Unlock()
	x.op.Lock()
	defer x.op.Unlock()
	s.mu.Lock()
	if x.status != "disconnected" && x.status != "error" {
		s.mu.Unlock()
		return nil, errors.New("串口正在使用。")
	}
	for _, a := range s.sessions {
		if a == x || !oneOf(a.status, "opening", "connected", "closing") {
			continue
		}
		if o.IsRTT() && a.options.IsRTT() && a.options.RTT.Serial == o.RTT.Serial {
			s.mu.Unlock()
			return nil, errors.New("该 J-Link 已在另一个 RTT 会话中使用。多个 J-Link 同时使用时请填写各自的序列号。")
		}
		if !o.IsRTT() && !a.options.IsRTT() && strings.EqualFold(a.options.Path, o.Path) {
			s.mu.Unlock()
			return nil, errors.New("串口已在另一个会话中打开。")
		}
	}
	oldPort := x.port
	x.port = nil
	x.options = o
	x.status = "opening"
	x.capture = o.Capture
	x.generation++
	generation := x.generation
	s.mu.Unlock()
	if oldPort != nil {
		_ = oldPort.Close()
	}
	s.finishJournal(x)
	if o.Capture {
		j, e := NewJournal(s.directory, id)
		s.mu.Lock()
		if e != nil {
			x.capture = false
			x.errors++
			s.emitLocked(Event{Type: "warning", ID: id, Text: "会话记录失败：" + e.Error()})
		} else {
			x.journal = j
		}
		s.mu.Unlock()
	}
	port, e := s.OpenPort(o)
	s.mu.Lock()
	if e != nil {
		x.status = "disconnected"
		x.errors++
		s.recordLocked(x, "SYS", nil, "连接失败："+e.Error())
		s.mu.Unlock()
		s.finishJournal(x)
		return nil, e
	}
	x.port = port
	x.status = "connected"
	if o.IsRTT() {
		s.statusLocked(x, port)
		if o.RTT.UsesLogger() {
			s.recordLocked(x, "SYS", nil, "已连接 "+o.RTT.Summary()+"（JLinkRTTLogger 只读，RTT 日志与串口数据一样显示和保存）")
		} else {
			s.recordLocked(x, "SYS", nil, fmt.Sprintf("已连接 %s（可收发：发送写入 RTT 下行通道 %d）", o.RTT.Summary(), o.RTT.Channel))
		}
	} else {
		line := fmt.Sprintf("已连接 %s · %d bps", o.Path, o.BaudRate)
		if q, ok := port.(queueSizer); ok {
			x.rxQueue, x.txQueue = q.QueueSizes()
			if x.rxQueue > 0 {
				line += fmt.Sprintf(" · 驱动接收缓冲 %d KiB", x.rxQueue/1024)
			}
		}
		s.recordLocked(x, "SYS", nil, line)
	}
	budget := make(rxBudget, rxQueueBytes/rxCharge)
	x.rxBudget = budget
	result := s.snapshotLocked(x)
	s.mu.Unlock()
	go s.read(x, port, generation, budget)
	return result, nil
}

type rxChunk struct {
	data    []byte
	err     error
	errs    uint32
	inQueue uint32
	stat    bool
}

// read only reads: every chunk is copied and queued for process, so the next
// ReadFile is issued immediately and the driver queue is drained even while
// the processor waits for the service lock (export, batch, other sessions).
// The queue blocks on the first exhausted budget (bytes or slots).
func (s *Service) read(x *session, p Port, generation uint64, budget rxBudget) {
	ch := make(chan rxChunk, rxQueueChunks)
	go s.process(x, p, generation, ch, budget)
	defer close(ch)
	buf := make([]byte, rxReadSize)
	cs, _ := p.(commStats)
	_, hasStatus := p.(statusPort)
	var lastTick time.Time
	for {
		n, e := p.Read(buf)
		c := rxChunk{err: e}
		if n > 0 {
			budget.reserve(n)
			c.data = append([]byte(nil), buf[:n]...)
		}
		if cs != nil && e == nil {
			if errs, q, err := cs.CommStatus(); err == nil {
				c.errs, c.inQueue, c.stat = errs, q, true
			}
		}
		tick := hasStatus && n == 0 && time.Since(lastTick) > 50*time.Millisecond
		if tick {
			lastTick = time.Now() // let process drain RTT status lines while idle
		}
		if n > 0 || e != nil || tick || c.errs != 0 || (c.stat && c.inQueue > 0) {
			ch <- c
		}
		if e != nil {
			return
		}
		if n == 0 {
			time.Sleep(time.Millisecond)
		}
	}
}

func (s *Service) process(x *session, p Port, generation uint64, ch <-chan rxChunk, budget rxBudget) {
	for c := range ch {
		budget.release(len(c.data))
		b64 := ""
		if len(c.data) > 0 {
			b64 = base64.StdEncoding.EncodeToString(c.data)
		}
		s.mu.Lock()
		if x.generation != generation || x.status != "connected" {
			s.mu.Unlock()
			continue // keep draining until the reader stops
		}
		s.statusLocked(x, p)
		if c.stat {
			s.commLocked(x, c.errs, c.inQueue)
		}
		if len(c.data) > 0 {
			s.recordOwnedLocked(x, "RX", c.data, b64, "")
		}
		if c.err != nil {
			e := c.err
			s.stopPeriodicLocked(x)
			x.status = "error"
			x.generation++
			x.errors++
			if x.options.IsRTT() {
				s.recordLocked(x, "SYS", nil, "J-Link RTT 已断开："+e.Error())
			} else {
				s.recordLocked(x, "SYS", nil, "设备断开："+e.Error())
			}
			s.emitLocked(Event{Type: "warning", ID: x.id, Text: e.Error()})
			s.mu.Unlock()
			go func() {
				x.op.Lock()
				defer x.op.Unlock()
				s.mu.Lock()
				same := x.port == p
				if same {
					x.port = nil
				}
				s.mu.Unlock()
				p.Close()
				if same {
					s.finishJournal(x)
				}
			}()
			continue
		}
		s.mu.Unlock()
	}
}

// commNoticeEvery limits driver-error notices in the log (all are counted).
var commNoticeEvery = time.Second

// commLocked counts ClearCommError results and writes a Chinese SYS notice.
func (s *Service) commLocked(x *session, errs uint32, inQueue uint32) {
	if inQueue > x.inQueueMax {
		x.inQueueMax = inQueue
	}
	if errs == 0 {
		return
	}
	parts := []string{}
	if errs&ceRxOver != 0 {
		x.overruns++
		parts = append(parts, "驱动缓冲溢出，可能丢失数据（CE_RXOVER）")
	}
	if errs&ceOverrun != 0 {
		x.overruns++
		parts = append(parts, "串口硬件 FIFO 溢出，可能丢失数据（CE_OVERRUN）")
	}
	if errs&ceFrame != 0 {
		x.frameErrors++
		parts = append(parts, "帧错误（CE_FRAME），请检查波特率/数据位/停止位")
	}
	if errs&ceRxParity != 0 {
		x.parityErrors++
		parts = append(parts, "校验错误（CE_RXPARITY），请检查校验位设置")
	}
	if len(parts) == 0 || time.Since(x.lastCommNotice) < commNoticeEvery {
		return
	}
	x.lastCommNotice = time.Now()
	text := strings.Join(parts, "；") + fmt.Sprintf("。累计溢出 %d 次、帧错误 %d 次、校验错误 %d 次。", x.overruns, x.frameErrors, x.parityErrors)
	s.recordLocked(x, "SYS", nil, text)
	if errs&(ceRxOver|ceOverrun) != 0 {
		s.emitLocked(Event{Type: "warning", ID: x.id, Text: "串口接收溢出，可能丢失数据。"})
	}
}

// statusPort is implemented by ports that report connection messages (the
// J-Link RTT logger); they appear in the log as SYS lines.
type statusPort interface{ TakeStatus() []string }

func (s *Service) statusLocked(x *session, p Port) {
	if sp, ok := p.(statusPort); ok {
		for _, line := range sp.TakeStatus() {
			s.recordLocked(x, "SYS", nil, line)
		}
	}
}

// OpenAny opens a serial port or a J-Link RTT session according to o.Kind.
func OpenAny(o Options) (Port, error) {
	if o.IsRTT() {
		return OpenRTT(*o.RTT)
	}
	return OpenSerial(o)
}

func (s *Service) finishJournal(x *session) {
	s.mu.Lock()
	j := x.journal
	x.journal = nil
	s.mu.Unlock()
	if j != nil {
		j.Close()
		s.mu.Lock()
		x.archiveLocked(j)
		s.mu.Unlock()
	}
}
func (s *Service) stopPeriodicLocked(x *session) {
	if x.periodic != nil {
		close(x.periodic.cancel)
		x.periodic = nil
	}
}
func (s *Service) Close(id string) (any, error) {
	x, e := s.get(id)
	if e != nil {
		return nil, nil
	}
	x.op.Lock()
	defer x.op.Unlock()
	s.mu.Lock()
	s.stopPeriodicLocked(x)
	x.status = "closing"
	x.generation++
	p := x.port
	x.port = nil
	s.mu.Unlock()
	if p != nil {
		_ = p.Close()
	}
	x.send.Lock()
	x.send.Unlock()
	s.mu.Lock()
	x.status = "disconnected"
	if x.options.IsRTT() {
		s.recordLocked(x, "SYS", nil, "J-Link RTT 已断开。")
	} else {
		s.recordLocked(x, "SYS", nil, "串口已断开，周期发送已停止。")
	}
	s.mu.Unlock()
	s.finishJournal(x)
	return s.Snapshot(id)
}
func (s *Service) Remove(id string) error {
	_, e := s.Close(id)
	if e != nil {
		return e
	}
	s.mu.Lock()
	delete(s.sessions, id)
	s.mu.Unlock()
	return nil
}
func (s *Service) Send(id string, payload Payload) (any, error) {
	data, e := payload.Bytes()
	if e != nil {
		return nil, e
	}
	x, e := s.get(id)
	if e != nil {
		return nil, e
	}
	s.mu.Lock()
	p, gen := x.port, x.generation
	connected := x.status == "connected"
	s.mu.Unlock()
	if !connected || p == nil {
		return nil, errors.New("请先连接当前串口。")
	}
	if !x.send.TryLock() {
		return nil, errors.New("串口正在发送，请稍后重试。")
	}
	defer x.send.Unlock()
	s.mu.Lock()
	valid := x.generation == gen && x.status == "connected"
	s.mu.Unlock()
	if !valid {
		return nil, errors.New("串口已关闭。")
	}
	remaining := data
	for len(remaining) > 0 {
		var n int
		n, e = p.Write(remaining)
		if e != nil {
			break
		}
		if n == 0 {
			e = io.ErrShortWrite
			break
		}
		remaining = remaining[n:]
	}
	if e == nil {
		e = p.Drain()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if x.generation != gen || x.status != "connected" {
		return nil, errors.New("设备已断开，发送未确认。")
	}
	if e != nil {
		x.errors++
		s.stopPeriodicLocked(x)
		s.recordLocked(x, "SYS", nil, "发送失败："+e.Error())
		return nil, e
	}
	s.recordLocked(x, "TX", data, "")
	return map[string]any{"length": len(data), "status": "submitted"}, nil
}
func (s *Service) StartPeriodic(id string, payload Payload, interval int) (any, error) {
	if interval < 10 || interval > 3600000 {
		return nil, errors.New("间隔应为 10–3600000 ms。")
	}
	if _, e := payload.Bytes(); e != nil {
		return nil, e
	}
	x, e := s.get(id)
	if e != nil {
		return nil, e
	}
	s.mu.Lock()
	if x.status != "connected" {
		s.mu.Unlock()
		return nil, errors.New("请先连接当前串口。")
	}
	s.stopPeriodicLocked(x)
	p := &periodic{interval: interval, cancel: make(chan struct{})}
	x.periodic = p
	s.recordLocked(x, "SYS", nil, fmt.Sprintf("周期发送开始 · %d ms", interval))
	s.mu.Unlock()
	go func() {
		ticker := time.NewTicker(time.Duration(interval) * time.Millisecond)
		defer ticker.Stop()
		next := time.Now()
		for {
			select {
			case <-p.cancel:
				return
			default:
			}
			s.mu.Lock()
			if x.periodic != p || x.status != "connected" {
				s.mu.Unlock()
				return
			}
			now := time.Now()
			if now.After(next) {
				p.skipped += int(now.Sub(next) / (time.Duration(interval) * time.Millisecond))
			}
			next = now.Add(time.Duration(interval) * time.Millisecond)
			s.mu.Unlock()
			_, err := s.Send(id, payload)
			s.mu.Lock()
			if x.periodic == p {
				if err == nil {
					p.count++
				} else if strings.Contains(err.Error(), "正在发送") {
					p.skipped++
				} else {
					s.stopPeriodicLocked(x)
					s.emitLocked(Event{Type: "warning", ID: id, Text: "周期发送已停止：" + err.Error()})
				}
			}
			s.mu.Unlock()
			select {
			case <-p.cancel:
				return
			case <-ticker.C:
			}
		}
	}()
	return s.Snapshot(id)
}
func (s *Service) StopPeriodic(id string) error {
	x, e := s.get(id)
	if e != nil {
		return e
	}
	s.mu.Lock()
	s.stopPeriodicLocked(x)
	s.mu.Unlock()
	return nil
}
func (s *Service) Capture(id string, on bool) (any, error) {
	x, e := s.get(id)
	if e != nil {
		return nil, e
	}
	x.op.Lock()
	defer x.op.Unlock()
	s.mu.Lock()
	needs := on && x.journal == nil
	s.mu.Unlock()
	if needs {
		j, e := NewJournal(s.directory, id)
		if e != nil {
			return nil, e
		}
		s.mu.Lock()
		x.journal = j
		s.mu.Unlock()
	}
	s.mu.Lock()
	x.capture = on
	s.mu.Unlock()
	return s.Snapshot(id)
}
func (s *Service) Clear(id string) (any, error) {
	x, e := s.get(id)
	if e != nil {
		return nil, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	x.records = nil
	x.cacheBytes = 0
	return map[string]any{"cutoff": x.seq}, nil
}
func (s *Service) Records(id, scope string, ids []uint64) ([]Record, []string, error) {
	entries, files, err := s.cacheEntries(id, scope, ids)
	if err != nil {
		return nil, nil, err
	}
	records := make([]Record, len(entries))
	for i, h := range entries {
		records[i] = h.record()
	}
	return records, files, nil
}

func (s *Service) cacheEntries(id, scope string, ids []uint64) ([]historyEntry, []string, error) {
	x, e := s.get(id)
	if e != nil {
		return nil, nil, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	records := append([]historyEntry(nil), x.records...)
	files := append([]string{}, x.archivedFiles...)
	if x.journal != nil {
		_, _, _, f := x.journal.Stats()
		files = append(files, f...)
	}
	if scope == "visible" {
		set := map[uint64]bool{}
		for _, i := range ids {
			set[i] = true
		}
		out := []historyEntry{}
		for _, r := range records {
			if set[r.rec.Seq] {
				out = append(out, r)
			}
		}
		records = out
	}
	return records, files, nil
}
func (s *Service) Shutdown() {
	s.mu.Lock()
	ids := []string{}
	for id := range s.sessions {
		ids = append(ids, id)
	}
	s.mu.Unlock()
	var wg sync.WaitGroup
	for _, id := range ids {
		wg.Add(1)
		go func(id string) { defer wg.Done(); s.Close(id) }(id)
	}
	wg.Wait()
}
