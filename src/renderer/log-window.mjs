// A bounded view onto the session, not a second log cache. Count UTF-16 units
// before escaping/marking; mixed and hex previews add up to 512 bytes per row.
export const LOG_PAGE=1000, LOG_TAIL=400, LOG_CHARS=1024*1024;
function units(row,mode){
  const preview=Math.min(512,row.length);
  if(mode==='hex')return preview*4+24;
  return row.text.length+(mode==='mixed'?preview*3+24:0);
}

// Always include focus. Fill the preferred context before it, then the rest
// after it, then backfill at the tail. A page turn overlaps the old viewport
// even when line lengths (and therefore the number of rows per page) vary.
export function logWindow(list,mode,focus=list.length-1,before=LOG_PAGE/2,limit=LOG_PAGE){
  if(!list.length)return {start:0,end:0};
  let start=focus,end=focus+1,used=units(list[focus],mode);
  function extendBack(count,chars){
    while(start>0&&end-start<limit&&count>0){
      const n=units(list[start-1],mode);
      if(used+n>chars)break;
      used+=n;start--;count--;
    }
  }
  extendBack(before,LOG_CHARS/2);
  while(end<list.length&&end-start<limit){
    const n=units(list[end],mode);
    if(used+n>LOG_CHARS)break;
    used+=n;end++;
  }
  extendBack(limit,LOG_CHARS);
  return {start,end};
}

// IDs are monotonically increasing. If the seen marker was evicted or hidden
// by a direction filter, count surviving rows newer than that marker.
export function unreadCount(list,seenId){
  let lo=0,hi=list.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(list[mid].id<=seenId)lo=mid+1;else hi=mid;
  }
  return list.length-lo;
}
