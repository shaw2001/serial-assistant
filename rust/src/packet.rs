// SAB1: magic, little-endian JSON length, JSON [states, rows], then concatenated bytes.
// No Base64 on this path. The original Batch remains owned until WebView accepts it.
use super::*;
pub struct Packet {
    pub batch: Batch,
    header: Vec<u8>,
    size: usize,
}
impl Packet {
    pub fn new(batch: Batch) -> Self {
        let rows: Vec<_> = batch
            .events
            .iter()
            .map(|e| {
                let r = &e.record;
                (
                    &e.id,
                    r.seq,
                    &r.time,
                    r.timezone_offset,
                    r.monotonic_ms,
                    &r.direction,
                    r.length,
                    &r.text,
                )
            })
            .collect();
        let header = serde_json::to_vec(&(&batch.states, rows))
            .expect("serial metadata has only JSON fields");
        let size = 8 + header.len() + batch.events.iter().map(|e| e.record.length).sum::<usize>();
        Self {
            batch,
            header,
            size,
        }
    }
    pub fn size(&self) -> usize {
        self.size
    }
    pub fn write(&self, mut dst: &mut [u8]) -> Result<()> {
        ensure!(dst.len() == self.size, "共享缓冲长度无效");
        dst.write_all(b"SAB1")?;
        dst.write_all(&u32::try_from(self.header.len())?.to_le_bytes())?;
        dst.write_all(&self.header)?;
        for e in &self.batch.events {
            dst.write_all(&e.record.data_base64)?;
        }
        ensure!(dst.is_empty(), "记录长度不匹配");
        Ok(())
    }
}
impl Batch {
    pub fn use_shared(&self) -> bool {
        self.events.len() >= 128
            || self.events.iter().map(|e| e.record.length).sum::<usize>() >= 16384
    }
}
