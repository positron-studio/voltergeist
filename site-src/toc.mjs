// The contents sidebar: open beside the text on a wide screen, folded above it on a narrow one, and the section being
// read marked with aria-current. Without JavaScript it is a plain open list.
const toc = document.querySelector('.with-toc .toc');
if (toc) {
  const details = toc.querySelector('details');
  const side = toc.closest('.side');
  const narrow = matchMedia('(max-width: 899px)');
  const fit = () => { details.open = !narrow.matches; };
  fit();
  narrow.addEventListener('change', fit);

  const links = new Map([...toc.querySelectorAll('a[href^="#"]')].map((a) => [decodeURIComponent(a.hash.slice(1)), a]));
  const heads = [...links.keys()].map((id) => document.getElementById(id)).filter(Boolean);
  let current = null;
  const set = (id) => {
    if (id === current) return;
    links.get(current)?.removeAttribute('aria-current');
    current = id;
    const a = links.get(id);
    if (!a) return;
    a.setAttribute('aria-current', 'true');
    // Keep the marked line inside the sidebar's own scroll box, without scrolling the page.
    if (!narrow.matches && side.scrollHeight > side.clientHeight) {
      const top = a.offsetTop, bottom = top + a.offsetHeight;
      if (top < side.scrollTop + 40) side.scrollTop = top - 40;
      else if (bottom > side.scrollTop + side.clientHeight - 40) side.scrollTop = bottom - side.clientHeight + 40;
    }
  };
  // The section being read is the last heading above a line a quarter of the way down the window.
  const pick = () => {
    const line = innerHeight * 0.25;
    let id = heads[0]?.id;
    for (const h of heads) { if (h.getBoundingClientRect().top <= line) id = h.id; else break; }
    set(id);
  };
  const io = new IntersectionObserver(pick, { rootMargin: '0px 0px -75% 0px' });
  for (const h of heads) io.observe(h);
  addEventListener('resize', pick);
  pick();
}
