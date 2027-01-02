// The one style sheet. Sizes follow one scale, colours come from colour.mjs, and the brand ground is the same
// in light and dark while everything else follows the reader's setting.
const SYSTEM = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const FORMATS = { '.woff2': 'woff2', '.woff': 'woff', '.ttf': 'truetype', '.otf': 'opentype' };
export const FONT_TYPES = Object.freeze(Object.keys(FORMATS));

const scheme = (c) => `--ground:${c.ground};--surface:${c.surface};--ink:${c.ink};--soft:${c.soft};--line:${c.line};--link:${c.link}`;

export function styleSheet({ hero, light, dark }, { font } = {}) {
  return `${font ? `@font-face{font-family:Brand;src:url("/${font}") format("${FORMATS[font.slice(font.lastIndexOf('.'))]}");font-display:optional}\n` : ''}:root{
  color-scheme:light dark;
  --brand:${hero.ground};--brand-ink:${hero.ink};--brand-soft:${hero.soft};--button:${hero.button};--on-button:${hero.onButton};
  ${scheme(light)};
  --head:${font ? 'Brand, ' : ''}${SYSTEM};
  --gap:clamp(4.5rem, 3rem + 7vw, 9rem);
  --side:clamp(1.25rem, 5vw, 3rem);
}
@media (prefers-color-scheme:dark){:root{${scheme(dark)}}}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;background:var(--ground);color:var(--ink);font:1.0625rem/1.65 ${SYSTEM};overflow-wrap:break-word}
img,video{display:block;max-width:100%;height:auto}
h1,h2{font-family:var(--head);font-weight:800;letter-spacing:-.025em;line-height:1.05;margin:0;text-wrap:balance}
h1{font-size:clamp(2.75rem, 1.6rem + 5.4vw, 5.75rem);letter-spacing:-.04em;line-height:.98}
h2{font-size:clamp(1.75rem, 1.3rem + 1.9vw, 2.875rem)}
p,ul,dl,figure{margin:0}
a{color:var(--link);text-underline-offset:.2em;text-decoration-thickness:.08em}
a:hover{text-decoration-thickness:.14em}
:focus-visible{outline:3px solid var(--link);outline-offset:4px;border-radius:.25rem}
.top :focus-visible,.hero :focus-visible,.intro :focus-visible,.close :focus-visible{outline-color:var(--brand-ink)}
.wrap{width:100%;max-width:74rem;margin-inline:auto;padding-inline:var(--side)}
.soft{color:var(--soft)}
.skip{position:absolute;left:-999rem;top:0;z-index:2;padding:.75rem 1.25rem;background:var(--surface)}
.skip:focus{left:0}
.lead{font-size:clamp(1.25rem, 1.1rem + .8vw, 1.625rem);line-height:1.4;text-wrap:pretty}

.top,.hero,.intro,.close{background:var(--brand);color:var(--brand-ink)}
.top .wrap{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding-block:1.25rem}
.top a{color:inherit;text-decoration:none}
.home{display:flex;align-items:center;gap:.75rem;min-width:0;font-weight:700;letter-spacing:-.01em}
.home img{border-radius:22.5%;flex:none}
.top nav{display:flex;gap:.25rem}
.top nav a{padding:.6rem .7rem;color:var(--brand-soft)}
.top nav a:hover,.top nav [aria-current]{color:var(--brand-ink);text-decoration:underline;text-decoration-thickness:.12em}

.hero{padding-top:clamp(2rem, 5vw, 4.5rem)}
.hero .lead,.intro .lead{color:var(--brand-soft);max-width:32ch;margin-top:1.25rem}
.stores{display:flex;flex-wrap:wrap;align-items:center;gap:.875rem 1.25rem;margin-top:2.25rem}
.button{display:inline-flex;align-items:baseline;gap:.4ch;min-height:3.25rem;padding:.85rem 1.5rem;border-radius:.875rem;background:var(--button);color:var(--on-button);font-weight:700;text-decoration:none}
.button span{font-weight:500}
.button:hover{text-decoration:underline}
.coming{font-weight:600;padding-left:1rem;border-left:3px solid var(--button)}
.screen,.stage img,.row img,.kit-tall img,.kit-wide img,.film-small img{border-radius:clamp(.75rem, 2.2vw, 1.5rem);background:var(--line)}
.stage img,.stage video{box-shadow:0 2rem 4rem -1.5rem rgb(0 0 0 / .45)}
/* the picture stands half on the brand ground and half on the page below it */
.hero{background:linear-gradient(var(--brand) calc(100% - 6rem), var(--ground) 0)}
.stage{margin-top:clamp(2.5rem, 7vw, 4rem)}
.hero-wide .stage video,.hero-wide .stage img{width:100%}
.hero-tall .stage img{width:min(66vw, 20rem);margin-inline:auto}
@media (min-width:60rem){
  .hero-tall .wrap{display:grid;grid-template-columns:1.25fr 1fr;align-items:center;gap:4rem}
  .hero-tall .stage{margin-top:0}
  .hero-tall .stage img{width:22rem}
  .hero-tall .pitch{padding-bottom:8rem}
  .hero-wide .pitch{display:grid;grid-template-columns:1.4fr 1fr;align-items:end;column-gap:4rem}
  .hero-wide .pitch h1{grid-row:1 / span 2}
  .hero-wide .pitch .stores{margin-top:1.5rem}
  .hero-wide{background:linear-gradient(var(--brand) calc(100% - 14rem), var(--ground) 0)}
}

.film,.shots,.about{padding-top:var(--gap)}
.film h2,.shots h2{margin-bottom:clamp(1.5rem, 3vw, 2.5rem)}
.film video{width:100%}
.row{display:flex;gap:clamp(.875rem, 2vw, 1.75rem);overflow-x:auto;scroll-snap-type:x proximity;margin-inline:calc(var(--side) * -1);padding:0 var(--side) 1rem;scroll-padding-inline:var(--side)}
.row figure{flex:none;scroll-snap-align:start}
.row.tall figure{width:min(64vw, 17rem)}
.row.wide figure{width:min(86vw, 35rem)}
@media (min-width:60rem){
  .row.tall.phone figure{width:calc((100% - 3 * 1.75rem) / 4)}
  .row.tall.tablet figure{width:22rem}
}
.row img{width:100%}
figcaption{margin-top:.875rem;font-size:1rem;line-height:1.4;color:var(--soft)}
@media (min-width:60rem){
  .row.wide{display:grid;grid-template-columns:1fr 1fr;overflow:visible}
  .row.wide figure{width:auto}
  /* an odd picture out would leave a hole */
  .row.wide figure:first-child:nth-last-child(odd){grid-column:1 / -1}
}

.about{padding-bottom:var(--gap)}
.about h2{margin-bottom:1.5rem}
@media (min-width:60rem){.about{display:grid;grid-template-columns:1fr 1.7fr;gap:4rem}}
.prose{max-width:46rem}
.prose > * + *{margin-top:1.1rem}
.about .prose{font-size:clamp(1.125rem, 1.05rem + .35vw, 1.3125rem);line-height:1.6}
.prose ul{list-style:none;padding:0;display:grid;gap:.6rem}
.prose li{position:relative;padding-left:1.6rem}
.prose li::before{content:"";position:absolute;left:0;top:.55em;width:.6rem;height:.6rem;border-radius:.18rem;background:var(--link)}

.close{padding-block:clamp(4rem, 9vw, 7rem)}
.close .wrap{display:grid;justify-items:center;text-align:center}
.close img{border-radius:22.5%;margin-bottom:1.5rem}
.close .stores{justify-content:center;margin-top:1.5rem}
.close .coming{border:0;padding:0}

.intro{padding-block:clamp(2.5rem, 6vw, 5rem) clamp(3rem, 7vw, 6rem)}
.intro h1{font-size:clamp(2.5rem, 1.8rem + 3.4vw, 4.5rem)}
.intro .lead{max-width:44ch}
.page{padding-block:clamp(3rem, 6vw, 5rem) var(--gap)}
.page h2{font-size:clamp(1.5rem, 1.3rem + .8vw, 2rem)}
.prose.page{max-width:74rem}
.prose.page > *{max-width:42rem}
.prose.page > * + h2,.page section + section{margin-top:clamp(2.5rem, 5vw, 4rem)}
.page section > h2{margin-bottom:1.25rem}
dt{font-weight:700}
dd{margin:.25rem 0 1rem}
.facts div{display:grid;gap:.15rem 2rem;padding-block:.9rem;border-top:1px solid var(--line)}
.facts div:last-child{border-bottom:1px solid var(--line)}
.facts dd{margin:0}
.facts dt{color:var(--soft);font-weight:500}
@media (min-width:40rem){.facts div{grid-template-columns:11rem 1fr}}
.contact{font-size:clamp(1.25rem, 1rem + 1.6vw, 2rem);font-weight:700;letter-spacing:-.01em}
.faq details{border-top:1px solid var(--line)}
.faq details:last-child{border-bottom:1px solid var(--line)}
.faq summary{padding-block:1.1rem;font-weight:700;cursor:pointer}
.faq p{padding-bottom:1.1rem;color:var(--soft)}
.kit{display:grid;gap:1.75rem clamp(1rem, 2.5vw, 2rem);align-items:end;justify-content:start}
.kit img{width:100%}
.kit figcaption .soft{display:block}
.kit .icon{width:min(12rem, 40vw)}
.kit .icon img{border-radius:22.5%}
.kit .film-small{width:min(100%, 30rem)}
.kit-tall{grid-template-columns:repeat(auto-fill, minmax(min(9rem, 42vw), 12rem))}
.kit-wide{grid-template-columns:repeat(auto-fill, minmax(min(100%, 18rem), 1fr))}
@media (min-width:40rem){.kit:not(.kit-tall, .kit-wide){grid-template-columns:auto auto}}

.foot{border-top:1px solid var(--line);font-size:1rem;color:var(--soft)}
.foot .wrap{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.75rem 2rem;padding-block:2rem}
.foot nav{display:flex;flex-wrap:wrap;gap:.25rem 1.5rem}
.foot nav a,.foot p a{display:inline-block;padding-block:.5rem}
@media (prefers-reduced-motion:no-preference){.button{transition:transform .15s}.button:active{transform:scale(.98)}}
`;
}
