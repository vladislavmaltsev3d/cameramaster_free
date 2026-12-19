'use strict';
(() => {
  const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const saveData = navigator.connection?.saveData;
  let active;

  // Every comparison consists of two equal-length, 20 fps GIFs. Decode only
  // the next pair and paint them together, even if one download finishes late.
  // These exports keep the previous frame and store transparent changes on top.
  function frames(bytes) {
    const table = mask => mask & 128 ? 6 << (mask & 7) : 0;
    const header = bytes.subarray(0, 13 + table(bytes[10]));
    const pieces = [];
    let cursor = header.length, start;
    function blocks() {
      while (cursor < bytes.length && bytes[cursor]) cursor += bytes[cursor] + 1;
      if (cursor >= bytes.length) throw Error('Incomplete frame');
      cursor++;
    }
    while (cursor < bytes.length && bytes[cursor] !== 59) {
      if (bytes[cursor] === 33) {
        if (bytes[cursor+1] === 249) {
          if (((bytes[cursor+3] >> 2) & 7) > 1) throw Error('Unexpected disposal');
          start = cursor;
        }
        cursor += 2;
        blocks();
      } else if (bytes[cursor] === 44) {
        if (start == null) throw Error('Missing frame control');
        cursor += 11 + table(bytes[cursor+9]);
        blocks();
        pieces.push(bytes.subarray(start, cursor));
        start = undefined;
      } else throw Error('Unexpected GIF block');
    }
    if (!pieces.length) throw Error('Empty GIF');
    return {
      length: pieces.length,
      decode: i => createImageBitmap(new Blob([header, pieces[i], ';'], {type:'image/gif'}))
    };
  }

  function setup(stage) {
    const button = stage.querySelector('button');
    const label = button.querySelector('span');
    const layers = [...stage.querySelectorAll('.layer')];
    const slider = stage.querySelector('input');
    const name = slider ? slider.getAttribute('aria-label') : layers[0].querySelector('img').alt;
    let controller, streams, next = 0, pending, native = false, running = false, timer;
    function status(text) {
      label.textContent = text;
      button.setAttribute('aria-label', text + ' · ' + name);
      stage.classList.toggle('loading', text === 'Loading…');
      stage.classList.toggle('playing', text === 'Pause' || text === 'Stop');
    }
    if (slider) {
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
    } else layers[0].addEventListener('click', () => button.click());

    function halt(reset = false) {
      running = false;
      clearTimeout(timer);
      cancelAnimationFrame(pending);
      if (reset || !streams || native) {
        controller?.abort();
        controller = null;
        streams = null;
        native = false;
        next = 0;
        stage.classList.remove('painted');
        for (const layer of layers) layer.querySelector('canvas,.native')?.remove();
        status('Play');
      } else status('Resume');
      if (reset && active === api) active = null;
    }
    function playNative() {
      native = true;
      for (const layer of layers) {
        const img = new Image();
        img.className = 'native';
        img.alt = '';
        img.onerror = () => {if (img.isConnected) {halt(true);status('Retry')}};
        img.src = layer.dataset.clip;
        layer.append(img);
      }
      status('Stop');
    }
    async function play() {
      if (active && active !== api) active.reset();
      active = api;
      running = true;
      if (location.protocol === 'file:' || !window.createImageBitmap) return playNative();
      const session = controller ||= new AbortController();
      const valid = () => running && session === controller;
      try {
        if (!streams) {
          status('Loading…');
          const downloaded = await Promise.all(layers.map(async layer => {
            const response = await fetch(layer.dataset.clip, {signal:session.signal});
            if (!response.ok) throw Error(response.status);
            return new Uint8Array(await response.arrayBuffer());
          }));
          if (!valid()) return;
          streams = downloaded.map((data,i) => {
            const canvas = document.createElement('canvas');
            const poster = layers[i].querySelector('img');
            canvas.width = +poster.getAttribute('width');
            canvas.height = +poster.getAttribute('height');
            canvas.setAttribute('aria-hidden','true');
            layers[i].append(canvas);
            return {ctx:canvas.getContext('2d'), ...frames(data)};
          });
          if (streams.some(f=>f.length !== streams[0].length)) throw Error('Different lengths');
        }
        status('Pause');
        let deadline = performance.now();
        const tick = async () => {
          try {
            const images = await Promise.all(streams.map(f=>f.decode(next)));
            if (!valid()) { images.forEach(img=>img.close());return; }
            pending = requestAnimationFrame(() => {
              images.forEach((img,i) => {
                streams[i].ctx.drawImage(img, 0, 0);
                img.close();
              });
              stage.classList.add('painted');
              next = (next+1)%streams[0].length;
              deadline = Math.max(deadline+50,performance.now());
              timer = setTimeout(tick, Math.max(0,deadline-performance.now()-10));
            });
          } catch {
            if (valid()) {halt(true);active=api;running=true;playNative()}
          }
        };
        tick();
      } catch {
        if (valid()) {halt(true);active=api;running=true;playNative()}
      }
    }
    const api = {reset:()=>halt(true),pause:()=>{if(running)halt()},play};
    button.addEventListener('click',()=> running ? halt() : play());
    return api;
  }

  const players = new Map([...document.querySelectorAll('.stage')].map(stage=>[stage,setup(stage)]));
  const hero = document.querySelector('#lead .stage');
  if ('IntersectionObserver' in window) {
    let first = true;
    const visibility = new IntersectionObserver(entries=>{
      for (const entry of entries) {
        const player = players.get(entry.target);
        if (!entry.isIntersecting) player.pause();
        if (entry.target===hero && first && entry.intersectionRatio>.25) {
          first=false;
          if (!active && !location.hash && !document.hidden && !saveData && !lessMotion.matches && innerWidth>680) player.play();
        }
      }
    },{threshold:[0,.25,.5]});
    for (const stage of players.keys()) visibility.observe(stage);
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden)active?.pause()});
  // The original, smaller preset samples stay behind their own disclosure.
  for (const demo of document.querySelectorAll('details')) {
    demo.addEventListener('toggle',()=>{
      for (const img of demo.querySelectorAll('img[data-gif]')) {
        const key=img.dataset.gif;
        if (['pad','bake','motion'].includes(key)) continue;
        img.dataset.poster ||= img.getAttribute('src');
        if (demo.open && !lessMotion.matches && !saveData) {
          img.onerror=()=>{img.onerror=null;img.src=img.dataset.poster};
          img.src='media/'+key+'.gif';
        } else img.src=img.dataset.poster;
      }
    });
  }
})();
