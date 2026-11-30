const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..');
const source=fs.readFileSync(path.join(root,'marketing/site.js'),'utf8');
function route(url){
 const u=new URL(url,'https://mv.fovea.si'),redirects=[];
 const location={pathname:u.pathname,search:u.search,hash:u.hash,replace:u=>redirects.push(u)};
 vm.runInNewContext(source,{location,URLSearchParams,document:{querySelector:()=>null}});
 return redirects;
}
test('public home preserves legacy workspaces and payment returns without redirecting ordinary visitors',()=>{
 assert.deepEqual(route('/'),[]);assert.deepEqual(route('/#how-it-works'),[]);
 assert.deepEqual(route('/pricing'),[]);assert.deepEqual(route('/#the-look'),[]);
 assert.deepEqual(route('/#motion-studio-section?song=abc'),['/app#motion-studio-section?song=abc']);
 assert.deepEqual(route('/?checkout=receipt#credits-section'),['/app?checkout=receipt#credits-section']);
 assert.deepEqual(route('/?redirect=%2Flyric-editor%2Fabc'),['/app?redirect=%2Flyric-editor%2Fabc']);
 assert.deepEqual(route('/app?checkout=receipt#credits-section'),[]);
});
function assertPublicLinks(name, html){
 assert.doesNotMatch(html,/firebase-config|firebasejs|dashboard\.js/);
 for(const [,href] of html.matchAll(/href="(\/[^"?#]*)[^\"]*"/g)){
  if(!href||href==='/')continue;
  const file=path.join(root,href+(path.extname(href)?'':'.html'));
  assert.ok(fs.existsSync(file),`${name}: missing ${href}`);
 }
}
test('public pages are readable without auth and have valid internal links',()=>{
 for(const name of ['index','pricing','terms','privacy','refunds','contact','karaoke','lyric-alignment','lrc-to-video','vertical-lyric-video','multilingual-lyric-sync']){
  const html=fs.readFileSync(path.join(root,name+'.html'),'utf8');
  assert.match(html,/<html lang="en">/);
  assert.doesNotMatch(html,/suno-lyric-video|href="\/zh"/);
  assert.match(html,/property="og:title"/);assert.match(html,/property="og:description"/);
  assert.match(html,/property="og:url" content="https:\/\/fovea\.si/);
  assert.match(html,/rel="canonical" href="https:\/\/fovea\.si/);
  assert.match(html,/property="og:image" content="https:\/\/fovea\.si\/og-image\.png"/);
  assert.match(html,/name="twitter:card" content="summary_large_image"/);
  assertPublicLinks(name, html);
 }
 for(const name of ['index','pricing','karaoke','lyric-alignment','lrc-to-video','vertical-lyric-video','multilingual-lyric-sync']){
  const html=fs.readFileSync(path.join(root,name+'.html'),'utf8');
  assert.match(html,/"@type": "FAQPage"/, `${name}: missing FAQPage JSON-LD`);
 }
 for(const name of ['karaoke','lyric-alignment','lrc-to-video','vertical-lyric-video','multilingual-lyric-sync']){
  const html=fs.readFileSync(path.join(root,name+'.html'),'utf8');
  assert.match(html,/"@type": "HowTo"/, `${name}: missing HowTo JSON-LD`);
  assert.match(html,/"@type": "BreadcrumbList"/, `${name}: missing BreadcrumbList JSON-LD`);
 }
 assert.equal(fs.existsSync(path.join(root,'zh.html')), false);
 assert.equal(fs.existsSync(path.join(root,'suno-lyric-video.html')), false);
 const appHtml=fs.readFileSync(path.join(root,'app.html'),'utf8');
 assert.match(appHtml,/id="auth-overlay"/);
 assert.match(appHtml,/rel="canonical" href="https:\/\/fovea\.si\/app"/);
 assert.match(appHtml,/property="og:image" content="https:\/\/fovea\.si\/og-image\.png"/);
 assert.doesNotMatch(appHtml.slice(0, 1500), /\bAI\b/);
 assert.doesNotMatch(appHtml.slice(0, 1500), /Suno/i);
 const home=fs.readFileSync(path.join(root,'index.html'),'utf8');
 assert.match(home,/type="application\/ld\+json"/);
 assert.match(home,/"name": "Fovea Studio"/);
 assert.match(home,/"alternateName": "fovea\.si"/);
 assert.match(home,/"url": "https:\/\/fovea\.si"/);
 assert.match(home,/"price": "9\.99"/);
 assert.match(home,/"price": "19\.99"/);
 assert.match(home,/synthetic word timings/);
 assert.doesNotMatch(home,/suno/i);assert.match(home,/for your song/);assert.match(home,/Upload your track and lyrics/);assert.match(home,/Try free, no card required/);
 assert.doesNotMatch(home,/AI songs|AI music|AI-generated|\bUdio\b/i);
 assert.match(home,/class="nav-try"/);assert.match(home,/hero-video-slot/);assert.match(home,/example-lyric-video\.mp4/);
 assert.match(home,/id="faq"/);assert.match(home,/href="\/contact"/);
});
test('published packages match the checked-in official catalogue and enter authenticated billing',()=>{
 const line=fs.readFileSync(path.join(root,'../.env.example'),'utf8').split('\n').find(l=>l.startsWith('BILLING_PRODUCTS_JSON='));
 const catalog=JSON.parse(line.split('=').slice(1).join('='));
 const page=fs.readFileSync(path.join(root,'pricing.html'),'utf8');
 for(const product of catalog.filter(product=>product.kind==='subscription')){
  assert.ok(page.includes('/app?plan='+product.id+'#credits-section'));
  assert.ok(page.includes('$'+(product.price_cents/100).toFixed(2)));
  assert.ok(page.includes(product.credits.toLocaleString('en-US')+' credits'));
 }
 assert.doesNotMatch(page,/Credit pack|ONE-TIME PURCHASE|topup_200/);
 assert.doesNotMatch(page,/href="https:\/\/[^\"]*lemonsqueezy\.com\/checkout/);
 assert.match(page,/about \$1 per song/);
 assert.match(page,/about 2 songs/);
 assert.match(page,/no card/i);
 assert.match(page,/How do credit reservations and expiry work/);
 const notes=page.split('pricing-notes')[1].split('id="faq"')[0];
 assert.doesNotMatch(notes,/reserves the quoted credits/);
 assert.match(page,/\$9\.99/);assert.match(page,/\$19\.99/);assert.match(page,/\$29\.99/);
});

test('marketing previews share the video renderer rather than CSS lyric animation',()=>{
 const entry=fs.readFileSync(path.join(root,'motion/src/marketing-preview.ts'),'utf8');
 const sample=fs.readFileSync(path.join(root,'motion/src/marketing-demo.ts'),'utf8');
 assert.match(entry,/import \{RemotionPreview\} from '\.\/remotion-preview'/);
 assert.match(sample,/automaticPoster/);
 assert.doesNotMatch(entry,/service-api|firebase|archiveBrowserVideo/);
 const home=fs.readFileSync(path.join(root,'index.html'),'utf8');
 assert.match(home,/Each word is aligned automatically/);
 assert.ok(home.indexOf('Align your lyrics automatically')<home.indexOf('Refine only what needs it'));
 assert.doesNotMatch(home,/\bAI\b/);
 assert.doesNotMatch(home,/class="demo-lines"|class="poster-copy"/);
});

test('marketing pages on www and mv redirect to fovea.si while app pages stay on mv', () => {
  function routeWithHost(urlStr) {
    const u = new URL(urlStr);
    const redirects = [];
    const location = {
      hostname: u.hostname,
      pathname: u.pathname,
      search: u.search,
      hash: u.hash,
      replace: target => redirects.push(target)
    };
    vm.runInNewContext(source, { location, URLSearchParams, document: { querySelector: () => null } });
    return redirects;
  }
  assert.deepEqual(routeWithHost('https://www.fovea.si/pricing'), ['https://fovea.si/pricing']);
  assert.deepEqual(routeWithHost('https://mv.fovea.si/pricing'), ['https://fovea.si/pricing']);
  assert.deepEqual(routeWithHost('https://mv.fovea.si/'), ['https://fovea.si/']);
  assert.deepEqual(routeWithHost('https://mv.fovea.si/app'), []);
  assert.deepEqual(routeWithHost('https://fovea.si/pricing'), []);
});

test('new lyric landing pages keep How it works and FAQ on the current page', () => {
  function nav(name) {
    const html = fs.readFileSync(path.join(root, name + '.html'), 'utf8');
    return html.split('<nav aria-label="Main navigation">')[1].split('</nav>')[0];
  }
  const home = nav('index');
  assert.match(home, /<a href="\/#how-it-works">How it works<\/a>/);
  assert.match(home, /<a href="\/#faq">FAQ<\/a>/);
  for (const name of ['pricing', 'karaoke', 'contact', 'terms', 'privacy', 'refunds']) {
    const links = nav(name);
    assert.match(links, /href="\/#how-it-works"/, `${name} how-it-works`);
    assert.match(links, /href="\/#faq"/, `${name} faq`);
  }
  for (const name of ['lyric-alignment', 'lrc-to-video', 'vertical-lyric-video', 'multilingual-lyric-sync']) {
    const links = nav(name);
    assert.match(links, /<a href="#how-it-works">How it works<\/a>/, name);
    assert.match(links, /<a href="#faq">FAQ<\/a>/, name);
    assert.doesNotMatch(links, /href="\/#(?:how-it-works|faq)"/, name);
  }
});

test('public credit copy requires email verification and pricing FAQs are chosen by title', () => {
  const source = fs.readFileSync(path.join(root, '../scripts/build_marketing.py'), 'utf8');
  assert.doesNotMatch(source, /shared_product_faq\(\)\[/);
  assert.match(source, /faq_answer\(shared_product_faq\(\), 'How do credit reservations and expiry work\?'\)/);
  assert.match(source, /faq_answer\(shared_product_faq\(\), 'Do I need to own the music\?'\)/);
  for (const name of ['index', 'pricing', 'karaoke', 'lyric-alignment', 'lrc-to-video', 'vertical-lyric-video', 'multilingual-lyric-sync']) {
    const html = fs.readFileSync(path.join(root, name + '.html'), 'utf8');
    assert.match(html, /email verification/i, name);
    assert.doesNotMatch(html, /permanent credits once, with no card/, name);
  }
  const llms = fs.readFileSync(path.join(root, 'llms.txt'), 'utf8');
  assert.match(llms, /upon sign-up and email verification, or with Google sign-in/);
  assert.match(llms, /60 free permanent credits/);
});

test('llms.txt and sitemap.xml define standard SEO assets on fovea.si', () => {
  const llms = fs.readFileSync(path.join(root, 'llms.txt'), 'utf8');
  assert.match(llms, /# Fovea Studio/);
  assert.doesNotMatch(llms, /suno/i);
  assert.match(llms, /your song and lyrics/);
  assert.doesNotMatch(llms, /AI songs|AI music|AI-generated|\bAI\b/i);
  assert.match(llms, /60 free permanent credits/);
  assert.match(llms, /\$9\.99\/month/);
  assert.match(llms, /\$19\.99\/month/);
  assert.match(llms, /\$29\.99\/month/);
  assert.match(llms, /20 credits for audio-to-lyric/);
  assert.match(llms, /10 credits for motion video/);
  assert.match(llms, /English, Chinese, Japanese, and Korean/);
  assert.match(llms, /LRC/);
  assert.match(llms, /https:\/\/fovea\.si\/lyric-alignment/);
  assert.match(llms, /https:\/\/fovea\.si\/lrc-to-video/);
  assert.match(llms, /https:\/\/fovea\.si\/vertical-lyric-video/);
  assert.match(llms, /https:\/\/fovea\.si\/multilingual-lyric-sync/);
  assert.doesNotMatch(llms, /Udio/);
  assert.doesNotMatch(llms, /4K/);
  assert.match(llms, /https:\/\/fovea\.si/);

  const sitemap = fs.readFileSync(path.join(root, 'sitemap.xml'), 'utf8');
  assert.match(sitemap, /<loc>https:\/\/fovea\.si\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/fovea\.si\/lyric-alignment<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/fovea\.si\/lrc-to-video<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/fovea\.si\/karaoke<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/fovea\.si\/vertical-lyric-video<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/fovea\.si\/multilingual-lyric-sync<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/fovea\.si\/pricing<\/loc>/);
  assert.doesNotMatch(sitemap, /mv\.fovea\.si/);

  const robots = fs.readFileSync(path.join(root, 'robots.txt'), 'utf8');
  assert.match(robots, /Sitemap: https:\/\/fovea\.si\/sitemap\.xml/);
  assert.doesNotMatch(robots, /mv\.fovea\.si/);
});
