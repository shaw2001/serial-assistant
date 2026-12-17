// The grammar is deliberately literal: whitespace joins terms on the same
// row, | starts an alternative, and double quotes protect spaces and pipes.
// Bound both work per search and markup per row, even on repetitive dumps.
export const MAX_DECORATIONS=24;
const MAX_TERMS=24;

function parse(source){
  const groups=[];
  let term='',group=[],quoted=false;
  function addTerm(){if(term)group.push(term);term='';}
  function addGroup(){addTerm();if(group.length)groups.push(group);group=[];}
  for(let i=0;i<source.length;i++){
    const ch=source[i];
    if(ch==='\\'&&['"','|'].includes(source[i+1]))term+=source[++i];
    else if(ch==='"')quoted=!quoted;
    else if(!quoted&&ch==='|')addGroup();
    else if(!quoted&&/\s/.test(ch))addTerm();
    else term+=ch;
  }
  addGroup();
  if(!groups.length&&source)groups.push([source]);
  return groups;
}

export function compileSearch(source){
  const groups=source.length>256?[]:parse(source);
  const error=source.length>256||groups.flat().length>MAX_TERMS?'搜索最多 256 个字符、24 个关键词。':'';
  // Escaped literal regexes keep match offsets correct with non-ASCII case
  // folding. No regular expression syntax is accepted from the search box.
  const patterns=error?[]:groups.map(group=>group.map(term=>new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu')));
  function test(re,str){re.lastIndex=0;return re.test(str);}
  // A bit per matching OR branch: no arrays of strings retained per row.
  function match(text,hex=''){
    let mask=0;
    for(let i=0;i<patterns.length;i++){
      if(patterns[i].every(re=>test(re,text)||(hex&&test(re,hex))))mask|=1<<i;
    }
    return mask;
  }
  function ranges(text,mask){
    if(!mask)return [];
    const found=[];
    for(let i=0;i<patterns.length;i++){
      if(!(mask&(1<<i)))continue;
      for(const re of patterns[i]){
        re.lastIndex=0;
        let m,count=0;
        while(count++<MAX_DECORATIONS&&(m=re.exec(text)))found.push({start:m.index,end:m.index+m[0].length,type:'search'});
      }
    }
    found.sort((a,b)=>a.start-b.start);
    const merged=[];
    for(const r of found){
      const last=merged.at(-1);
      if(last&&r.start<last.end)last.end=Math.max(last.end,r.end);
      else if(merged.length===MAX_DECORATIONS)break;
      else merged.push(r);
    }
    return merged;
  }
  return {source,error,match,ranges};
}
