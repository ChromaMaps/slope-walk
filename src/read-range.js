// Keep memory proportional to the requested slice even when a static server
// ignores Range and streams a whole raster or 76 MB pipeline archive part.
export async function readRange(response,start,length,{allowEOF=false,onBytes}={}) {
  if(response.status!==206 && response.status!==200) {
    throw Error('Range request failed (HTTP '+response.status+')');
  }
  const header=response.headers.get('Content-Range');
  if(response.status===206 && header && !header.startsWith('bytes '+start+'-')) {
    await response.body?.cancel();
    throw Error('Unexpected range offset');
  }
  if(!response.body) throw Error('Empty range response');
  let skip=response.status===200?start:0, written=0;
  const reader=response.body.getReader(), out=new Uint8Array(length);
  try {
    while(written<length) {
      const {value,done}=await reader.read();
      if(done) break;
      onBytes?.(value.length);
      const from=Math.min(skip,value.length);
      skip-=from;
      const part=value.subarray(from,from+length-written);
      out.set(part,written);
      written+=part.length;
    }
  } finally {
    await reader.cancel().catch(()=>{});
  }
  if(!written || (!allowEOF && written!==length)) throw Error('Incomplete range response');
  return written===length ? out.buffer : out.buffer.slice(0,written);
}
