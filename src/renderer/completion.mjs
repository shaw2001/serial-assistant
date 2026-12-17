// Complete just the current token, never silently append arguments from a
// previous command. Matching is case-sensitive, as it is in a device shell.
export function startCompletion(value,caret,history,commands){
  if(!caret||value.length>1024||/[\r\n]/.test(value))return null;
  const before=value.slice(0,caret),prefix=before.trimStart();
  if(!prefix||/\s$/.test(prefix))return null;
  const suffix=value.slice(caret).match(/^\S*/)[0];
  const candidates=new Set();
  for(const list of [history,...Object.values(commands)]){
    for(const c of list){
      if(c.mode!=='text'||!c.content||c.content.length>1024||/[\x00-\x1f\x7f]/.test(c.content))continue;
      const line=c.content.trimStart();
      if(!line.startsWith(prefix))continue;
      const rest=line.slice(prefix.length).match(/^\S*/)[0];
      if(rest.endsWith(suffix))candidates.add(rest.slice(0,rest.length-suffix.length));
    }
  }
  const tails=[...candidates];
  if(!tails.length||tails.length===1&&!tails[0])return null;
  let common=tails[0];
  for(const tail of tails){
    let n=0;
    while(n<common.length&&common[n]===tail[n])n++;
    common=common.slice(0,n);
  }
  // A shared UTF-16 high surrogate is not a common character.
  common=common.replace(/[\uD800-\uDBFF]$/,'');
  return {original:value,caret,common,tails,index:-1,word:prefix.match(/\S+$/)[0],suffix};
}

export function advanceCompletion(cycle){
  const {original,caret,tails,common,word,suffix}=cycle;
  const index=cycle.current===undefined?-1:(cycle.index+1)%tails.length;
  const insert=index===-1?common:tails[index];
  cycle.index=index;
  cycle.current=original.slice(0,caret)+insert+original.slice(caret);
  cycle.position=caret+insert.length;
  const sample=tails.slice(0,5).map(t=>(word+t+suffix).slice(0,36)).join('  ·  ');
  cycle.message=tails.length===1?'':(index<0?'共 '+tails.length+' 项':(index+1)+'/'+tails.length)+'  '+sample+(tails.length>5?' …':'')+'（Tab 切换，Esc 还原）';
}
