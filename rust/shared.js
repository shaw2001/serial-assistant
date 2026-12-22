// Copies just the bytes retained by the log model. Views into a released WebView
// buffer must never escape this handler.
(()=>{
 const w=window.chrome?.webview;
 if(!w?.addEventListener || typeof w.releaseBuffer!=='function')return;
 const decoder=new TextDecoder('utf-8',{fatal:true});
 w.addEventListener('sharedbufferreceived',e=>{
   const id=e.additionalData?.serialBatch;
   if(!Number.isSafeInteger(id))return;
   let buf;
   try{
     buf=e.getBuffer();
     const v=new DataView(buf);
     if(v.getUint32(0)!==0x53414231)throw Error('共享数据版本无效');
     const n=v.getUint32(4,true);
     let pos=n+8;
     const [states,rows]=JSON.parse(decoder.decode(new Uint8Array(buf,8,n)));
     const events=rows.map(([id,seq,time,timezoneOffset,monotonicMs,direction,length,text])=>{
       if(!Number.isSafeInteger(length)||length<0||pos+length>buf.byteLength)throw Error('共享记录长度无效');
       const dataBytes=new Uint8Array(buf,pos,length).slice();
       pos+=length;
       return {type:'record',id,record:{type:'record',seq,time,timezoneOffset,monotonicMs,direction,length,text,dataBytes}};
     });
     if(pos!==buf.byteLength)throw Error('共享记录不完整');
     window.__nativeResolve(id,{ok:true,value:{states,events}});
   }catch(err){
     window.__serialShared=false;
     window.__nativeResolve(id,{ok:false,error:String(err)});
   }finally{if(buf)w.releaseBuffer(buf);}
 });
 window.__serialShared=true;
})();
