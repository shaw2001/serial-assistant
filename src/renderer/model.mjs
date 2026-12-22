// Plain loop: Uint8Array.from(atob(s),fn) goes through the iterator protocol per byte
// and was ~5x slower on 300 KB/s streams.
export const fromBase64=s=>{const b=atob(s),n=b.length,u=new Uint8Array(n);for(let i=0;i<n;i++)u[i]=b.charCodeAt(i);return u;};
export const toHex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0').toUpperCase()).join(' ');
// The log pane keeps up to LOG_ROW_CAP lines (and raw records to rebuild them).
export const LOG_ROW_CAP=50000,LOG_BYTE_CAP=64*1024*1024;
// A one-byte read can retain a typed-array object, string fragment and
// source id. Limit this overhead separately from the raw byte budget.
export const LOG_PART_CAP=3*LOG_ROW_CAP;
function recordCost(record){
  // Don't rely solely on the wire length: SYS records have zero raw bytes.
  const raw=Math.floor((record.dataBase64?.length||0)*3/4);
  return Math.max(record.length||0,raw)+2*(record.text?.length||0)+256;
}
// A literal replace(/.../g,'…') can retain a rope node per match in V8.
// Use a callback for dense binary controls, keeping normal text on a fast path.
function visibleControls(text){
  return /[\0\r\n]/.test(text)?text.replace(/[\0\r\n]/g,c=>c==='\0'?'␀':c==='\r'?'␍':'␊'):text;
}
export class LogModel{
  constructor(encoding='utf-8',newline='auto'){this.encoding=encoding;this.newline=newline;this.records=[];this._rows=[];this._rowStart=0;this.recordBytes=0;this.rowBytes=0;this.partCount=0;this.trimmed=0;this.nextRow=0;this.breakStream();}
  get rows(){return this._rowStart?this._rows.slice(this._rowStart):this._rows;}
  get rowCount(){return this._rows.length-this._rowStart;}
  prune(){
    while(this.rowCount>LOG_ROW_CAP||this.rowBytes>LOG_BYTE_CAP||this.partCount>LOG_PART_CAP){
      const r=this._rows[this._rowStart];
      this._rows[this._rowStart++]=null; // release large buffers before array compaction
      this.rowBytes-=r.length+(r.textBytes||0);
      this.partCount-=r.parts.length;
      this.trimmed++;
      if(this.current===r)this.current=null;
      if(this.pendingCR===r)this.pendingCR=null;
      if(this.pendingAuto?.row===r)this.pendingAuto=null;
    }
    if(this._rowStart>4096){this._rows=this._rows.slice(this._rowStart);this._rowStart=0;}
  }
  decode(decoder,data,stream=false){return this.encoding==='ascii'?Array.from(data,b=>b<128?String.fromCharCode(b):'�').join(''):decoder.decode(data,{stream});}
  breakStream(){if(this.pendingCR&&this.newline==='crlf')this.pendingCR.text+='␍';if(this.decoder){const rest=this.decoder.decode();if(rest&&this.current)this.current.text+=rest;}this.decoder=new TextDecoder(this.encoding==='ascii'?'windows-1252':this.encoding);this.current=null;this.pendingCR=null;this.pendingAuto=null;}
  clear(){this.records=[];this._rows=[];this._rowStart=0;this.recordBytes=0;this.rowBytes=0;this.partCount=0;this.breakStream();}
  rebuild(){const records=this.records.slice();this._rows=[];this._rowStart=0;this.rowBytes=0;this.partCount=0;this.breakStream();for(const r of records)this.consume(r);}
  setEncoding(encoding){if(encoding===this.encoding)return;this.encoding=encoding;this.rebuild();}
  setNewline(newline){if(!['auto','crlf','lf','cr','none','batch'].includes(newline)||newline===this.newline)return;this.newline=newline;this.rebuild();}
  row(record){const r={id:++this.nextRow,time:record.time,direction:record.direction,text:'',parts:[],length:0,sources:[],closed:false};this._rows.push(r);this.prune();return r;}
  part(row,data,seq){
    if(data.length){
      const n=row.parts.length,prev=row.parts[n-1];
      // Adjacent spans from one read form one raw view, even across CR/LF.
      if(prev&&prev.buffer===data.buffer&&prev.byteOffset+prev.length===data.byteOffset){
        row.parts[n-1]=new Uint8Array(prev.buffer,prev.byteOffset,prev.length+data.length);
      }else{
        row.parts.push(data);this.partCount++;
      }
      row.length+=data.length;this.rowBytes+=data.length;
    }
    if(row.sources[row.sources.length-1]!==seq)row.sources.push(seq);
    this.prune();
  }
  append(record){
    this.records.push(record);this.recordBytes+=recordCost(record);
    if(this.records.length>LOG_ROW_CAP*1.25||this.recordBytes>LOG_BYTE_CAP){
      let n=0,bytes=this.recordBytes;
      while(this.records.length-n>LOG_ROW_CAP||bytes>LOG_BYTE_CAP*0.9){
        bytes-=recordCost(this.records[n++]);
      }
      this.records=this.records.slice(n);this.recordBytes=bytes;
    }
    this.consume(record);
  }
  consume(record){
    if(record.direction==='SYS'){this.breakStream();const row=this.row(record);row.text=record.text||'';row.sources=[record.seq];row.textBytes=2*row.text.length;this.rowBytes+=row.textBytes;this.prune();return;}
    const data=record.dataBytes??fromBase64(record.dataBase64);
    if(record.direction==='TX'){let at=0;const decoder=new TextDecoder(this.encoding==='ascii'?'windows-1252':this.encoding);while(at<data.length){const row=this.row(record),part=data.subarray(at,Math.min(at+8192,data.length));this.part(row,part,record.seq);row.text=visibleControls(this.decode(decoder,part,at+part.length<data.length).replace(/[\r\n]/g,''));at+=part.length;}return;}
    const feed=(row,part)=>{
      this.part(row,part,record.seq);
      row.text+=visibleControls(this.decode(this.decoder,part,true));
    };
    if(this.newline==='none'||this.newline==='batch'){
      if(this.newline==='batch')this.current=null;
      for(let at=0;at<data.length;){if(!this.current)this.current=this.row(record);const row=this.current,end=Math.min(data.length,at+8192-row.length),part=data.subarray(at,end);feed(row,part);at=end;if(row.length>=8192)this.current=null;}
      return;
    }
    let at=0;
    if(this.pendingAuto)at=this.resumeAuto(data,record);
    if(this.pendingCR){
      const row=this.pendingCR;this.pendingCR=null;
      if(data[0]===10){this.eat(row,data,0,record);row.closed=true;this.current=null;at=1;}
      else row.text+='␍';
    }
    while(at<data.length){
      if(!this.current)this.current=this.row(record);
      const row=this.current,limit=Math.min(data.length,at+8192-row.length);let end=at;
      // Decode non-delimiters as a run, not one tiny allocation per byte.
      // A final CR in CRLF mode still has to wait for the next read.
      while(end<limit){
        const b=data[end];
        if(b===10&&(this.newline==='auto'||this.newline==='lf'))break;
        if(b===13&&(this.newline==='auto'||this.newline==='cr'||
          (this.newline==='crlf'&&(end+1===data.length||data[end+1]===10))))break;
        end++;
      }
      if(end>at){feed(row,data.subarray(at,end));at=end;}
      if(at<limit){
        const b=data[at];
        at=this.eat(row,data,at,record);
        if(this.newline==='crlf'&&at===data.length)this.pendingCR=row;
        else{
          row.closed=true;this.current=null;
          if(this.newline==='auto')at=this.autoTail(row,data,at,record,b);
          else if(this.newline==='crlf')at=this.eat(row,data,at,record);
        }
      }
      if(row.length>=8192)this.current=null;
    }
  }
  // Auto newline: one line ends at CRLF, CR, LF, and also at the two-byte
  // oddities CR CR LF (a "\r\n" sent through a tty that maps LF to CRLF) and
  // LF CR (some firmware prints "\n\r"). Counting those as two breaks used to
  // put a blank row between every line. Real empty lines (LF LF, CRLF CRLF)
  // still show as empty rows. Works across chunk boundaries via pendingAuto.
  eat(row,data,at,record){this.part(row,data.subarray(at,at+1),record.seq);this.decoder.decode(data.subarray(at,at+1),{stream:true});return at+1;}
  autoTail(row,data,at,record,b){
    if(at>=data.length){this.pendingAuto={row,k:b===13?'r':'n'};return at;}
    if(b===13){
      if(data[at]===10)return this.eat(row,data,at,record);
      if(data[at]===13){if(at+1>=data.length){this.pendingAuto={row,k:'rr'};return this.eat(row,data,at,record);}if(data[at+1]===10)return this.eat(row,data,this.eat(row,data,at,record),record);}
      return at;
    }
    if(data[at]===13&&data[at+1]!==10)return this.eat(row,data,at,record);
    return at;
  }
  resumeAuto(data,record){const {row,k}=this.pendingAuto;this.pendingAuto=null;let at=0;
    if(k==='r'){if(data[0]===10)return this.eat(row,data,0,record);if(data[0]===13){if(data.length===1){this.pendingAuto={row,k:'rr'};return this.eat(row,data,0,record);}if(data[1]===10)return this.eat(row,data,this.eat(row,data,0,record),record);}return 0;}
    if(k==='rr'){if(data[0]===10)return this.eat(row,data,0,record);const empty=this.row(record);empty.closed=true;return 0;}
    if(data[0]===13&&data[1]!==10)at=this.eat(row,data,0,record);
    return at;}
  prefix(row,max=512){const result=new Uint8Array(Math.min(row.length,max));let at=0;for(const part of row.parts){const n=Math.min(part.length,result.length-at);result.set(part.subarray(0,n),at);at+=n;if(at===result.length)break;}return result;}
}
