// A "copy" button on every code block but program output (```text). The shell prompt ($, class p) is left out of what is copied.
for (const pre of document.querySelectorAll('pre')) {
  if (pre.parentElement.classList.contains('codebox') || pre.dataset.lang === 'text') continue;
  const box = document.createElement('div');
  box.className = pre.textContent.trim().includes('\n') ? 'codebox' : 'codebox one';
  pre.replaceWith(box);
  box.append(pre);
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'copy';
  b.textContent = 'cpy';
  b.addEventListener('click', async () => {
    const c = pre.cloneNode(true);
    for (const p of c.querySelectorAll('.p')) p.remove();
    try { await navigator.clipboard.writeText(c.textContent.replace(/\n$/, '')); b.textContent = 'copied'; }
    catch { b.textContent = 'select'; }
    setTimeout(() => { b.textContent = 'cpy'; }, 1500);
  });
  box.append(b);
}
