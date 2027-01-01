(function(){
  const io=new IntersectionObserver((es)=>{es.forEach(e=>{if(e.isIntersecting)e.target.classList.add('visible')})},{threshold:0.3});
  document.querySelectorAll('.act').forEach(a=>io.observe(a));

  function animateCount(el,from,to,duration){
    const start=performance.now();
    function tick(now){
      const t=Math.min(1,(now-start)/duration);
      const eased=1-Math.pow(1-t,3);
      el.textContent=Math.round(from+(to-from)*eased).toLocaleString();
      if(t<1)requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  // Animated counters: add class="js-count" data-to="N" [data-from="0"] [data-duration="1500"]
  // Fires as soon as the element is within ~300px of the viewport — no delay — so the number
  // is already correct by the time it's actually on screen even on fast scrolls.
  const counters=document.querySelectorAll('.js-count');
  counters.forEach(el=>{
    const from=parseInt(el.dataset.from||'0',10);
    const to=parseInt(el.dataset.to,10);
    const dur=parseInt(el.dataset.duration||'1200',10);
    el.textContent=to.toLocaleString(); // static fallback: target value, in case JS or IO never fires
    let done=false;
    const cio=new IntersectionObserver((es)=>{
      if(es[0].isIntersecting&&!done){
        done=true;
        el.textContent=from.toLocaleString();
        requestAnimationFrame(()=>animateCount(el,from,to,dur));
      }
    },{threshold:0,rootMargin:'0px 0px 300px 0px'});
    cio.observe(el);
  });

  const progressEl=document.getElementById('progress');
  if(progressEl){
    window.addEventListener('scroll',()=>{
      const h=document.documentElement;
      const pct=(h.scrollTop/(h.scrollHeight-h.clientHeight))*100;
      progressEl.style.width=pct+'%';
    },{passive:true});
  }
})();
