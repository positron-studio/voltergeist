// A "copy" button on every code block but program output (```text). The shell prompt ($, class p) is left out of what is copied.
for (const pre of document.querySelectorAll('pre')) {
  if (pre.parentElement.classList.contains('codebox') || pre.dataset.lang === 'text') continue;
  const box = document.createElement('div');
  box.className = 'codebox';
  pre.replaceWith(box);
  box.append(pre);
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'copy';
  b.textContent = 'copy';
  b.addEventListener('click', async () => {
    const c = pre.cloneNode(true);
    for (const p of c.querySelectorAll('.p')) p.remove();
    try { await navigator.clipboard.writeText(c.textContent.replace(/\n$/, '')); b.textContent = 'copied'; }
    catch { b.textContent = 'select and copy'; }
    setTimeout(() => { b.textContent = 'copy'; }, 1500);
  });
  box.append(b);
}
