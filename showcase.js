'use strict';
(() => {
  // The showcase GIFs keep the previous frame under transparent
  // pixels. Decode complete frames as they arrive instead of waiting for 20 MB.
  async function* frames(url, signal) {
    const response = await fetch(url, {signal});
    if (!response.ok) throw Error('Could not load ' + url);
    const reader = response.body.getReader();
    const palette = mask => mask & 128 ? 6 << (mask & 7) : 0;
    const cache = [];
    let header, control, buffer = new Uint8Array(0);
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      const bytes = new Uint8Array(buffer.length + value.length);
      bytes.set(buffer);
      bytes.set(value, buffer.length);
      buffer = bytes;
      let cursor = 0;
      if (!header) {
        if (bytes.length < 13 || bytes.length < 13 + palette(bytes[10])) continue;
        cursor = 13 + palette(bytes[10]);
        header = bytes.slice(0, cursor);
      }
      while (cursor < bytes.length && bytes[cursor] !== 59) {
        const image = bytes[cursor] === 44;
        if (!image && bytes[cursor] !== 33) throw Error('Unexpected GIF block');
        let end = cursor + (image ? 11 + palette(bytes[cursor+9]) : 2);
        while (end < bytes.length && bytes[end]) end += bytes[end] + 1;
        if (end >= bytes.length) break; // Partial block continues in the next chunk.
        const block = bytes.subarray(cursor, ++end);
        cursor = end;
        if (!image) {
          if (block[1] === 249) control = block.slice();
          continue;
        }
        if (!control || ((control[3] >> 2) & 7) > 1) throw Error('Unexpected disposal');
        const frame = new Blob([header,control,block,';'], {type:'image/gif'});
        cache.push(frame);
        control = null;
        yield frame;
      }
      buffer = bytes.subarray(cursor);
    }
    if (!cache.length || buffer[0] !== 59) throw Error('Incomplete GIF');
    while (!signal.aborted) yield* cache;
  }

  function setupSlider(stage, slider) {
    const [left,right] = stage.querySelectorAll('.stamp');
    function split() {
      const value = Number(slider.value);
      stage.style.setProperty('--divide', value + '%');
      slider.setAttribute('aria-valuetext', value+'% '+left.textContent+', '+(100-value)+'% '+right.textContent);
      left.hidden = value < 22;
      right.hidden = value > 78;
    }
    slider.addEventListener('input', split);
    split();
  }

  // Keep the most recent paused clips ready for a quick scroll back. Do not
  // hold the whole gallery in memory after a visitor reaches the last section.
  const paused = new Set();
  function player(stage) {
    const layers = [...stage.querySelectorAll('.layer')];
    const slider = stage.querySelector('input');
    const frameTime = 1000 / Number(stage.dataset.fps || 20);
    if (slider) setupSlider(stage,slider);
    let session, running = false, timer, request, deadline;
    function release() {
      paused.delete(release);
      session?.controller.abort();
      session?.images?.forEach(image=>image.close());
      session = null;
      stage.classList.remove('painted');
      for (const layer of layers) layer.querySelector('canvas,.native')?.remove();
    }
    function native() {
      release();
      for (const layer of layers) {
        const img = new Image();
        img.className='native';
        img.alt='';
        img.onerror=()=>img.remove();
        img.src=layer.dataset.clip;
        layer.append(img);
      }
    }
    function draw() {
      if (!running || !session?.images) return;
      session.images.forEach((image,i)=>{
        session.streams[i].ctx.drawImage(image,0,0);
        image.close();
      });
      session.images=null;
      stage.classList.add('painted');
      deadline=Math.max(deadline+frameTime,performance.now());
      timer=setTimeout(prepare,Math.max(0,deadline-performance.now()-10));
    }
    async function prepare() {
      const current=session;
      if (!running || !current || current.busy) return;
      current.busy=true;
      try {
        if (!current.images) {
          const pair=await Promise.all(current.streams.map(s=>s.frames.next()));
          if (session!==current) return;
          const images=await Promise.all(pair.map(f=>createImageBitmap(f.value)));
          if (session!==current) {images.forEach(img=>img.close());return;}
          current.images=images;
        }
        // Both sides advance in one browser paint, regardless of network speed.
        if (running) request=requestAnimationFrame(draw);
      } catch {
        if (session!==current) return;
        if (running) native(); else release();
      } finally {
        current.busy=false;
      }
    }
    return visible=>{
      if (running===visible) return;
      running=visible;
      stage.classList.toggle('playing',visible);
      if (!visible) {
        clearTimeout(timer);
        cancelAnimationFrame(request);
        if (!session || !stage.classList.contains('painted')) return release();
        paused.add(release);
        if (paused.size>2) paused.values().next().value();
        return;
      }
      paused.delete(release);
      if (location.protocol==='file:' || !window.createImageBitmap || !window.ReadableStream) return native();
      if (!session) {
        const controller=new AbortController();
        const streams=layers.map(layer=>{
          const canvas=document.createElement('canvas');
          const poster=layer.querySelector('img');
          canvas.width=+poster.getAttribute('width');
          canvas.height=+poster.getAttribute('height');
          canvas.setAttribute('aria-hidden','true');
          layer.append(canvas);
          return {ctx:canvas.getContext('2d'),frames:frames(layer.dataset.clip,controller.signal)};
        });
        session={controller,streams};
      }
      deadline=performance.now();
      prepare();
    };
  }

  const players=new Map();
  for (const stage of document.querySelectorAll('.stage')) players.set(stage,player(stage));

  // Short preset samples inside disclosures follow the same visibility rule.
  for (const img of document.querySelectorAll('details img[data-gif]')) {
    if (!img.getAttribute('src').endsWith('.jpg')) continue;
    const poster=img.getAttribute('src');
    img.onerror=()=>{if (img.getAttribute('src')!==poster) img.src=poster};
    players.set(img,visible=>{
      const src=visible ? 'media/'+img.dataset.gif+'.gif' : poster;
      if (img.getAttribute('src')!==src) img.src=src;
    });
  }
  const inView=new Set();
  const observer=new IntersectionObserver(entries=>{
    for (const entry of entries) {
      const visible=entry.isIntersecting && entry.intersectionRatio>0;
      if (visible) inView.add(entry.target); else inView.delete(entry.target);
      players.get(entry.target)(visible && !document.hidden);
    }
  },{threshold:[0,0.001]});
  for (const node of players.keys()) observer.observe(node);
  function updateView() {
    for (const node of inView) players.get(node)(!document.hidden);
  }
  document.addEventListener('visibilitychange',updateView);
  window.addEventListener('pagehide',()=>{for(const node of inView)players.get(node)(false)});
  window.addEventListener('pageshow',updateView);
})();
