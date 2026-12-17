'use strict';
// Rendering is deliberately throttled by up to 1 s. Wait for the expected
// frame, rather than assuming that a fixed delay works on busy CI runners.
module.exports=async function waitForLog(el,count,ready=()=>true){
  const expected=' / '+count+' 条缓存';
  for(let attempt=0;attempt<100;attempt++){
    if(el('records').textContent.endsWith(expected)&&ready())return;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw new Error('waiting for '+count+' log rows; got '+el('records').textContent);
};
