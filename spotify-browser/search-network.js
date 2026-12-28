// Only runs in the extension's dedicated Spotify search page. Keep all request
// objects in the page and return a bounded list of public track metadata.
(() => {
  if (new URLSearchParams(location.search).get('potok-read') !== 'search-data') return;
  const endpoint = 'https://api-partner.spotify.com/pathfinder/v2/query';
  const original = window.fetch;
  const fetchPage = original.bind(window);
  let seed, blockedUntil = 0, width = 2;
  const restore = () => { if (window.fetch === observe) window.fetch = original; };
  const timer = setTimeout(restore,15000);

  function parse(page) {
    const search = page?.data?.searchV2;
    const entries = search?.tracksV2?.items ?? search?.tracks?.items;
    if (page?.errors?.length || !Array.isArray(entries)) return [];
    return entries.slice(0,10).flatMap(entry => {
      const t = entry?.item?.data ?? entry?.itemV2?.data ?? entry?.data;
      const id = t?.uri?.match(/^spotify:track:([a-zA-Z0-9]{22})$/)?.[1];
      const artist = t?.artists?.items?.map(a=>a.profile?.name).filter(Boolean).join('; ');
      if (!id || !artist || !t.name || t.playability?.playable===false) return [];
      return [{id,title:t.name,artist,album:t.albumOfTrack?.name || '',
        duration:t.duration?.totalMilliseconds ?? t.trackDuration?.totalMilliseconds ?? 0}];
    });
  }
  function limit(response) {
    if (response.status!==429) return false;
    const seconds=Number(response.headers.get('Retry-After')) || 60;
    blockedUntil=Date.now()+Math.max(1,seconds)*1000;
    width=1;
    return true;
  }
  function observe(input,init) {
    if ((input instanceof Request ? input.url : String(input))!==endpoint) return fetchPage(input,init);
    const req=new Request(input,init);
    const body=req.clone().json().catch(()=>null);
    return fetchPage(req.clone()).then(response=>{
      if (response.ok && req.method==='POST') {
        const copy=response.clone();
        void body.then(async payload=>{
          const v=payload?.variables;
          if (!['searchDesktop','searchTracks','searchTracksV2'].includes(payload?.operationName)
            || typeof v?.searchTerm!=='string' || (v.offset ?? 0)!==0) return;
          const tracks=parse(await copy.json());
          if (!tracks.length || seed) return;
          seed={req,payload,tracks};
          restore();
          clearTimeout(timer);
        }).catch(()=>{});
      } else limit(response);
      return response;
    });
  }
  window.fetch=observe;
  window.potokSearchBatch=async (queries,deadline)=>{
    if (!Array.isArray(queries) || queries.length>8 || queries.some(q=>typeof q!=='string'||q.length>220)) return null;
    const stop=Math.min(Date.now()+6500,deadline);
    while (!seed && !blockedUntil && Date.now()<stop) await new Promise(r=>setTimeout(r,80));
    if (Date.now()<blockedUntil) return {limited:true,blockedUntil};
    if (!seed) return null;
    const {req,payload,tracks}=seed;
    const output=Array(queries.length).fill(null);
    const end=Math.min(deadline,Date.now()+16000);
    let cursor=0;
    while (cursor<queries.length && Date.now()<end && Date.now()>=blockedUntil) {
      const start=Date.now();
      const slots=queries.slice(cursor,cursor+width);
      const results=await Promise.all(slots.map(async query=>{
        if (query===payload.variables.searchTerm) return {query,tracks};
        try {
          const variables={...payload.variables,searchTerm:query};
          const response=await fetchPage(new Request(req.clone(),{
            body:JSON.stringify({...payload,variables}),redirect:'error',
            signal:AbortSignal.timeout(Math.max(1,Math.min(6000,end-Date.now())))
          }));
          if (limit(response) || !response.ok) return null;
          const items=parse(await response.json());
          return items.length ? {query,tracks:items} : null;
        } catch { return null; }
      }));
      for (const result of results) output[cursor++]=result;
      if (Date.now()<blockedUntil) return {limited:true,blockedUntil};
      if (results.some(r=>!r) || Date.now()-start>2000) width=1;
      else if (Date.now()-start<800) width=Math.min(3,width+1);
    }
    return output;
  };
})();
