import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
} from "@t3tools/shared/themePalettes";

const palette = (colors: typeof T3_CODE_LIGHT_THEME_COLORS) =>
  `--foreground:${colors.text};--muted-foreground:${colors.textMuted};--secondary:${colors.secondary};--border:${colors.border};--accent:${colors.accent};--card:${colors.surface}`;

const policy =
  "default-src 'none'; style-src 'unsafe-inline' https:; script-src 'unsafe-inline'; img-src https: data:; font-src https: data:; connect-src https:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'";

export function readerHtml(source: string) {
  // The first policy applies even if a later script changes or removes the meta element.
  const content = source.replace(/<(?:base|meta)\b(?:"[^"]*"|'[^']*'|[^'"<>])*>/gi, (tag) =>
    /^<base\b|http-equiv\s*=/i.test(tag) ? "" : tag,
  );
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<style>
:root{color-scheme:dark light;--font-sans:system-ui,sans-serif;--font-mono:ui-monospace,monospace;${palette(T3_CODE_LIGHT_THEME_COLORS)}}
@media(prefers-color-scheme:dark){:root{${palette(T3_CODE_DARK_THEME_COLORS)}}}
html,body{background:transparent;margin:0}body{display:flow-root;font:14px var(--font-sans);color:var(--foreground)}button,input,select{font:inherit;color:inherit}
</style><script>
(() => {
  const post = data => window.parent !== window ? window.parent.postMessage(data,"*") : window.webkit.messageHandlers.tandem.postMessage(data);
  const bridge = window.tandem = Object.freeze({
    send: message => post({type:"send",message}),
    dismiss: () => post({type:"dismiss"}),
    openUrl: url => post({type:"openUrl",url})
  });
  document.addEventListener("click",event=>{
    const el = event.target.closest("[data-tandem-send],[data-tandem-dismiss],a[href]");
    if(!el) return;
    event.preventDefault();
    if(el.hasAttribute("data-tandem-dismiss")) bridge.dismiss();
    else if(el.hasAttribute("data-tandem-send")) bridge.send(el.dataset.tandemSend);
    else bridge.openUrl(el.getAttribute("href"));
  },true);
  document.addEventListener("keydown",event=>{if(event.key==="Escape")bridge.dismiss()},true);
  document.addEventListener("DOMContentLoaded",()=>{
    let last, timer;
    const observer = new ResizeObserver(()=>{
      clearTimeout(timer);
      timer=setTimeout(()=>{
        const height=Math.min(560,Math.ceil(document.body.getBoundingClientRect().height));
        if(height!==last)post({type:"resize",height:last=height});
      },40);
    });
    observer.observe(document.body);
    observer.observe(document.documentElement);
  });
})();
</script></head><body>${content}</body></html>`;
}
