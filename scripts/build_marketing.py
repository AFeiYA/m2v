"""Build public, dependency-free pages, sitemap.xml, and llms.txt from the checked-in catalogue (no secrets)."""
import html
import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / 'frontend'
CANONICAL_ORIGIN = 'https://fovea.si'
# Drop a recorded MP4 at this path to replace the studio sample in every hero.
# One file is enough: frontend/marketing/example-lyric-video.mp4
EXAMPLE_VIDEO = '/marketing/example-lyric-video.mp4'
EXAMPLE_FILE = FRONTEND / 'marketing' / 'example-lyric-video.mp4'
ASSET_VERSION = '20261130_seo_geo'

BRAND_MARK = '<span class="brand-mark" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><circle cx="19" cy="19" r="2" fill="currentColor"/></svg></span>'
BRAND_HTML = '<span class="brand-name">Fovea <span class="brand-suffix">Studio</span></span>'

GUIDE_LINKS = [
    ('/lyric-alignment', 'Word-level lyric alignment', 'Separate vocals, align lyrics word by word, review timing anomalies, and drag boundaries on a timeline.'),
    ('/lrc-to-video', 'LRC to MP4 lyric video', 'Turn plain text, TXT, or LRC lyrics and an audio file into a word-synced 16:9 or 9:16 MP4.'),
    ('/karaoke', 'Dual-line karaoke videos', 'Create alternating two-line karaoke videos with smooth word sweeps and clean vocal separation.'),
    ('/vertical-lyric-video', '9:16 vertical lyric video', 'Export portrait scrolling lyrics framed inside 9:16 social safe zones with sentence-snapped clips.'),
    ('/multilingual-lyric-sync', 'EN · ZH · JA · KO lyric sync', 'Automatic language detection and word-level timing for English, Chinese, Japanese, and Korean songs.'),
]

COPY = {
    'how': 'How it works',
    'pricing': 'Pricing',
    'faq': 'FAQ',
    'support': 'Support',
    'try': 'Try free',
    'signin': 'Sign in',
    'blurb': 'Word-level lyric alignment and editable lyric videos.',
    'independent': 'Independent creative software.',
    'footer': [
        ('/lyric-alignment', 'Lyric alignment'),
        ('/lrc-to-video', 'LRC to MP4'),
        ('/karaoke', 'Karaoke videos'),
        ('/vertical-lyric-video', '9:16 vertical video'),
        ('/multilingual-lyric-sync', 'EN · ZH · JA · KO sync'),
        ('/pricing', 'Pricing'),
        ('/contact', 'Contact & support'),
        ('mailto:support@fovea.si', 'Email support'),
        ('/terms', 'Terms of service'),
        ('/privacy', 'Privacy policy'),
        ('/refunds', 'Refund policy'),
    ],
}

SITEMAP_PATHS = [
    '/',
    '/lyric-alignment',
    '/lrc-to-video',
    '/karaoke',
    '/vertical-lyric-video',
    '/multilingual-lyric-sync',
    '/pricing',
    '/contact',
    '/terms',
    '/privacy',
    '/refunds',
]

# These pages include their own #how-it-works and #faq sections.
# Homepage and pages without those sections keep linking to the homepage anchors.
LOCAL_SECTION_NAV_PAGES = frozenset({
    'lyric-alignment',
    'lrc-to-video',
    'vertical-lyric-video',
    'multilingual-lyric-sync',
})


def env_int(name):
    template = (ROOT / '.env.example').read_text()
    line = next(line for line in template.splitlines() if line.startswith(name + '='))
    return int(line.split('=', 1)[1].strip())


def rates():
    alignment = env_int('ALIGNMENT_CREDITS')
    export = env_int('MOTION_EXPORT_CREDITS')
    free = env_int('NEW_USER_PERMANENT_CREDITS')
    song = alignment + export
    return {'alignment': alignment, 'export': export, 'free': free, 'song': song}


def about_dollars(amount):
    nearest = round(amount)
    if abs(amount - nearest) < 0.05 and nearest >= 1:
        return f'${nearest}'
    return f'${amount:.2f}'


def song_count(credits, song_credits):
    songs = credits / song_credits
    if abs(songs - round(songs)) < 1e-9:
        return int(round(songs)), False
    return int(songs), True


def song_count_phrase(credits, song_credits):
    number, approximate = song_count(credits, song_credits)
    return f'about {number}' if approximate else str(number)


def catalog():
    template = (ROOT / '.env.example').read_text()
    line = next(line for line in template.splitlines() if line.startswith('BILLING_PRODUCTS_JSON='))
    return json.loads(line.split('=', 1)[1])


def creator_plan():
    return next(product for product in catalog() if product['id'] == 'creator_monthly_v2')


def plain_credit_facts():
    """Plain-language credit facts derived from the checked-in defaults. No invented prices."""
    rate = rates()
    creator = creator_plan()
    songs = creator['credits'] / rate['song']
    per_song = (creator['price_cents'] / 100) / songs
    free_number, free_approx = song_count(rate['free'], rate['song'])
    creator_number, creator_approx = song_count(creator['credits'], rate['song'])
    return {
        **rate,
        'per_song_amount': about_dollars(per_song),
        'per_song': f'about {about_dollars(per_song)} per song',
        'free_song_number': free_number,
        'free_songs': f'about {free_number} songs',
        'creator_price': f"{creator['price_cents'] / 100:.2f}",
        'creator_credits': f"{creator['credits']:,}",
        'creator_song_number': creator_number,
        'creator_songs': f'about {creator_number}' if creator_approx else str(creator_number),
        'free_approx': free_approx,
    }


def strip_tags(text):
    return html.unescape(re.sub(r'<[^>]+>', '', text)).strip()


def software_app_json_ld():
    rate = rates()
    offers = [
        {
            "@type": "Offer",
            "price": "0",
            "priceCurrency": "USD",
            "name": "Free Starter",
            "description": f"{rate['free']} free credits after email verification, or with Google sign-in, to create your first lyric videos, no credit card required",
        }
    ]
    for product in catalog():
        if product.get('kind') == 'subscription':
            price_str = f"{product['price_cents'] / 100:.2f}"
            offers.append({
                "@type": "Offer",
                "price": price_str,
                "priceCurrency": product.get("currency", "USD"),
                "name": product["name"],
                "description": f"{product['credits']:,} credits per month",
            })
    return {
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        "name": "Fovea Studio",
        "alternateName": "fovea.si",
        "url": "https://fovea.si",
        "applicationCategory": "MultimediaApplication",
        "operatingSystem": "Web",
        "description": "Word-level lyric alignment studio and lyric video maker. Separate vocals, align lyrics automatically, edit word boundaries on an interactive timeline, and export 16:9 or 9:16 MP4 videos.",
        "featureList": [
            "Automatic vocal separation before alignment",
            "Word-level audio-to-lyric alignment",
            "Interactive word-boundary timeline editor",
            "Automated timing anomaly inspection",
            "English, Chinese, Japanese, and Korean lyric alignment",
            "Plain text, TXT, and LRC lyric input",
            "9:16 portrait scroll with social safe areas",
            "16:9 dual-line karaoke and kinetic poster layouts",
            "720p and 1080p browser MP4 export via WebCodecs",
        ],
        "offers": offers,
    }


def faq_json_ld(items):
    return {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        "mainEntity": [
            {
                "@type": "Question",
                "name": strip_tags(question),
                "acceptedAnswer": {
                    "@type": "Answer",
                    "text": strip_tags(answer),
                },
            }
            for question, answer in items
        ],
    }


def howto_json_ld(name, description, steps):
    return {
        "@context": "https://schema.org",
        "@type": "HowTo",
        "name": strip_tags(name),
        "description": strip_tags(description),
        "step": [
            {
                "@type": "HowToStep",
                "position": index,
                "name": strip_tags(heading),
                "text": strip_tags(body),
            }
            for index, (heading, body) in enumerate(steps, 1)
        ],
    }


def breadcrumb_json_ld(page_title, canonical_url):
    return {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
            {
                "@type": "ListItem",
                "position": 1,
                "name": "Home",
                "item": f"{CANONICAL_ORIGIN}/",
            },
            {
                "@type": "ListItem",
                "position": 2,
                "name": strip_tags(page_title),
                "item": canonical_url,
            },
        ],
    }


def shell(title, description, content, *, page='home', path=None, extra_json_ld=()):
    copy = COPY
    canonical_path = '/' if page == 'home' else '/' + (path or page)
    canonical = CANONICAL_ORIGIN + canonical_path
    og_image = CANONICAL_ORIGIN + '/og-image.png'
    if page in LOCAL_SECTION_NAV_PAGES:
        how_href = '#how-it-works'
        faq_href = '#faq'
    else:
        how_href = '/#how-it-works'
        faq_href = '/#faq'

    def nav(name, url, key, extra=''):
        current = ' aria-current="page"' if page == key else ''
        return f'<a{extra} href="{url}"{current}>{name}</a>'

    footer = ''.join(f'<a href="{url}">{html.escape(label)}</a>' for url, label in copy['footer'])
    safe_title = html.escape(title)
    safe_description = html.escape(description)

    json_ld_blocks = []
    if page == 'home':
        json_ld_blocks.append(software_app_json_ld())
    json_ld_blocks.extend(extra_json_ld)
    json_ld = ''.join(
        f'\n<script type="application/ld+json">{json.dumps(block, ensure_ascii=False)}</script>'
        for block in json_ld_blocks
    )

    cf_token = (os.environ.get('CF_BEACON_TOKEN') or os.environ.get('CLOUDFLARE_WEB_ANALYTICS_TOKEN') or '').strip()
    if cf_token:
        analytics = f'\n<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon=\'{{"token": "{html.escape(cf_token)}"}}\'></script>'
    else:
        analytics = '\n<script>(function(){const t=window.CF_BEACON_TOKEN||document.querySelector(\'meta[name="cf-beacon-token"]\')?.getAttribute(\'content\');if(t&&!document.querySelector(\'script[src*="cloudflareinsights.com/beacon.min.js"]\')){const s=document.createElement(\'script\');s.defer=true;s.src=\'https://static.cloudflareinsights.com/beacon.min.js\';s.setAttribute(\'data-cf-beacon\',JSON.stringify({token:t}));document.head.appendChild(s);}})();</script>'

    return f'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{safe_title} · Fovea Studio</title><meta name="description" content="{safe_description}">
<meta name="theme-color" content="#11130e"><meta property="og:type" content="website"><meta property="og:site_name" content="Fovea Studio"><meta property="og:locale" content="en_US">
<meta property="og:title" content="{safe_title} · Fovea Studio"><meta property="og:description" content="{safe_description}"><meta property="og:url" content="{canonical}">
<meta property="og:image" content="{og_image}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="{safe_title} · Fovea Studio"><meta name="twitter:description" content="{safe_description}"><meta name="twitter:image" content="{og_image}">
<link rel="canonical" href="{canonical}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">
<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<link rel="stylesheet" href="/marketing/site.css?v={ASSET_VERSION}"><script src="/marketing/site.js?v={ASSET_VERSION}" defer></script>{json_ld}{analytics}</head>
<body><a class="skip" href="#main">Skip to content</a>
<header class="site-header"><a class="brand" href="/" aria-label="Fovea Studio home">{BRAND_MARK}{BRAND_HTML}</a>
<nav aria-label="Main navigation">{nav(copy['how'], how_href, 'how')}{nav('Lyric alignment', '/lyric-alignment', 'lyric-alignment')}{nav(copy['pricing'], '/pricing', 'pricing')}{nav(copy['faq'], faq_href, 'faq')}{nav(copy['support'], '/contact', 'contact', ' class="nav-support"')}<a class="nav-try" href="/app">{copy['try']}</a><a class="sign-in" href="/app">{copy['signin']} <span aria-hidden="true">↗</span></a></nav></header>
<main id="main">{content}</main>
<footer class="site-footer"><div><a class="brand" href="/" aria-label="Fovea Studio home">{BRAND_MARK}{BRAND_HTML}</a><p>{copy['blurb']}</p><p class="fine">{copy['independent']}</p></div>
<nav aria-label="Footer">{footer}</nav><p class="copyright">© 2026 Fovea Studio</p></footer></body></html>'''


def hero_media(mode='apple', ratio='9:16'):
    wide = ' wide-hero' if ratio == '16:9' else ''
    # Empty until the MP4 exists, so the page does not request a missing file.
    # Add frontend/marketing/example-lyric-video.mp4 and rerun this script to fill the slot.
    src = EXAMPLE_VIDEO if EXAMPLE_FILE.is_file() and EXAMPLE_FILE.stat().st_size > 0 else ''
    return f'''<div class="hero-art live-hero{wide}"><div class="art-top"><span>EXAMPLE LYRIC VIDEO</span><span>{ratio}</span></div>
<div class="hero-video-slot" data-example-src="{src}" data-aspect="{ratio}">
<!-- Swap slot: add frontend/marketing/example-lyric-video.mp4, then run python3 scripts/build_marketing.py. Until then the studio lyric component plays here. -->
<video class="hero-example" controls playsinline preload="none" hidden aria-label="Example lyric video"><source type="video/mp4"></video>
<div class="live-preview hero-preview" data-preview-mode="{mode}" role="img" aria-label="Example lyric video rendered by the studio video component"><p class="preview-loading">Loading studio preview…</p></div>
</div>
<div class="art-caption"><span>STUDIO SAMPLE</span><span>SILENT</span></div></div>'''


def answer_box(eyebrow, heading, summary):
    return f'''<section class="answer-section page-width"><div class="answer-box"><p class="eyebrow">{html.escape(eyebrow)}</p><h2>{html.escape(heading)}</h2><p>{summary}</p></div></section>'''


def spec_table(eyebrow, heading, rows):
    body = ''.join(
        f'<tr><th scope="row">{html.escape(label)}</th><td>{value}</td></tr>'
        for label, value in rows
    )
    return f'''<section class="spec-section page-width"><div class="spec-header"><p class="eyebrow">{html.escape(eyebrow)}</p><h2>{html.escape(heading)}</h2></div><table class="spec-table"><tbody>{body}</tbody></table></section>'''


def related_guides(current_path):
    cards = ''.join(
        f'<a class="guide-card" href="{href}"><h3>{html.escape(title)}</h3><p>{html.escape(desc)}</p><span class="guide-arrow">Explore workflow <span aria-hidden="true">↗</span></span></a>'
        for href, title, desc in GUIDE_LINKS
        if href != current_path
    )
    return f'''<section class="guide-section page-width"><div class="guide-header"><p class="eyebrow">LYRIC ALIGNMENT WORKFLOWS</p><h2>Built around exact word timing.</h2></div><div class="guide-links">{cards}</div></section>'''


def faq(items):
    blocks = []
    for question, answer in items:
        blocks.append(f'<details><summary>{question}</summary><p>{answer}</p></details>')
    return ''.join(blocks)


def faq_answer(items, question):
    """Look up one FAQ answer by its question title, independent of list order."""
    matches = [answer for item_question, answer in items if item_question == question]
    if len(matches) != 1:
        raise KeyError(question)
    return matches[0]


def shared_product_faq():
    facts = plain_credit_facts()
    return [
        ('Do I need to own the music?', 'You need permission to process and use the music, lyrics, and artwork. Uploading a file or pasting a public song link does not itself prove copyright ownership. Fovea Studio does not grant music licences. You are responsible for what you upload and publish.'),
        ('Which audio formats are supported?', f'Upload MP3, WAV, or FLAC, up to {env_int("MAX_UPLOAD_SIZE_MB")} MB per file. You can also paste a public song link to import audio and lyrics. Lyrics can be pasted as text or uploaded as TXT or LRC.'),
        ('Which lyric languages are supported?', 'Set the language to auto-detect, or choose English, Chinese, Japanese, or Korean before alignment. Auto-detect follows the lyric text. Those four are the explicit languages the aligner accepts. After alignment you can still correct any word.'),
        ('How accurate is the alignment?', 'Alignment is word-level, after vocal separation, and it can be wrong. Long instrumental breaks, repeated sections, ad-libs, and lyrics that do not match the vocal are the usual trouble spots. The product does not guarantee a perfect sync, and the samples on this site use synthetic timings rather than a measured accuracy score. Listen through the song and drag a word if it is off, then export.'),
        ('How do credits work?', f'Credits pay for processing. They are not cash. A new account receives {facts["free"]} permanent credits only after email verification, or when signing in with Google, with no card. That is {facts["alignment"]} credits to align a song, including vocal separation, and {facts["export"]} credits to unlock browser video exports for that song, so {facts["free"]} credits cover {facts["free_songs"]}. On Creator (${facts["creator_price"]} for {facts["creator_credits"]} credits, {facts["creator_songs"]} songs) a song is {facts["per_song"]}. After a song is unlocked, further browser exports of that song in 16:9 or 9:16, other layouts, and clips are 0 credits. Cloud server rendering, when you choose it, uses compute credits. The credit price of a song stays {facts["song"]} credits on every plan.'),
        ('How do credit reservations and expiry work?', 'Starting an alignment or a paid export reserves the quoted credits before the work runs. Success settles that reservation and does not charge it again. Failure or interruption releases the hold. Editing and previewing do not reserve credits. Monthly subscription credits expire at the end of the billing period and do not roll over. Expiring credits are used before permanent credits. The free credits on a new account are permanent and do not expire. A failed job cannot turn credits that have already expired into permanent credits.'),
    ]


def support_line():
    return '<p class="support-line">Need a hand? <a href="/contact">Contact support</a> or email <a href="mailto:support@fovea.si">support@fovea.si</a>.</p>'


def pricing_cards():
    facts = plain_credit_facts()
    cards = []
    for product in catalog():
        if product['kind'] != 'subscription':
            continue
        featured = product['id'] == 'pro_monthly_v2'
        name = product['name'].split(' (', 1)[0]
        price = f"{product['price_cents'] / 100:.2f}"
        credits = f"{product['credits']:,}"
        songs = song_count_phrase(product['credits'], facts['song'])
        description = f'Complete {songs} songs with unlimited browser exports.'
        button = 'primary' if featured else 'secondary'
        cards.append(
            f'''<article class="price-card {'featured' if featured else ''}"><span class="eyebrow">MONTHLY SUBSCRIPTION</span><h2>{name}</h2><p class="plan-description">{description}</p><p class="price"><span>${price}</span> <small>/ month</small></p><p class="credits">{credits} credits per billing month</p><ul><li>Unused monthly credits expire each billing period</li><li>Renews monthly until cancelled</li><li>Cancel in your billing portal</li><li>Lyric timing ({facts["alignment"]} credits) and video unlock ({facts["export"]} credits)</li><li>Further browser exports of an unlocked song are 0 credits</li></ul><a class="button {button}" href="/app?plan={product["id"]}#credits-section">Choose {name} <span aria-hidden="true">↗</span></a><p class="fine">USD. Taxes may apply. Final total at checkout.</p></article>'''
        )
    return '\n'.join(cards)


def home_specs():
    max_mb = env_int('MAX_UPLOAD_SIZE_MB')
    return [
        ('Audio input', f'MP3, WAV, or FLAC (up to {max_mb} MB), or a public song link you have permission to process.'),
        ('Lyric input', 'Plain text paste, TXT, or LRC lyric files.'),
        ('Vocal separation', 'Automatic vocal isolation before word alignment; optional skip for clean vocal-only stems.'),
        ('Alignment & editing', 'Word-level timestamps with drag-to-edit word boundaries and automated timing anomaly flags.'),
        ('Supported languages', 'Auto-detect, English, Chinese, Japanese, and Korean.'),
        ('Video layouts & ratios', '9:16 portrait scroll with social safe area, 16:9 dual-line karaoke, and kinetic poster.'),
        ('Export options', 'Browser WebCodecs MP4 in 720p or 1080p, full song or sentence-snapped excerpts, with cloud fallback.'),
    ]


def home_page():
    facts = plain_credit_facts()
    return f'''<section class="hero page-width"><div class="hero-copy"><p class="eyebrow"><span class="live-dot"></span> FOVEA STUDIO · WORD-LEVEL LYRIC ALIGNMENT</p><h1>Word-synced<br>lyrics for your song<br><em>and video.</em></h1><p class="lead">Upload your track and lyrics, or paste a public song link you have permission to use. Each word is aligned automatically after vocal separation. Drag any word boundary to refine timing, then export a 16:9 or 9:16 MP4.</p><div class="actions"><a class="button primary" href="/app">Try free, no card required <span aria-hidden="true">↗</span></a><a class="text-link" href="#the-look">Watch the layouts <span aria-hidden="true">↓</span></a></div><p class="fine">{facts["free"]} free credits after email verification or Google sign-in, {facts["free_songs"]}. No card required. <a href="/contact">Contact support</a></p><div class="hero-tags"><span>Vocal separation &amp; word alignment</span><span>EN · ZH · JA · KO</span><span>Word-level timing edits</span><span>MP4 · 16:9 and 9:16</span></div></div>
{hero_media()}</section>
<section class="workflow page-width" id="how-it-works"><div class="section-title"><p class="eyebrow">LESS FRICTION. MORE CREATING.</p><h2>From your audio track<br>to exact word timing.</h2></div><div class="steps"><article><span class="step-num">01</span><h3>Align your lyrics automatically</h3><p>Upload your track and lyrics, or paste a public song link. MP3, WAV, or FLAC. Vocals are separated and lyrics are aligned automatically to every word.</p></article><article><span class="step-num">02</span><h3>Refine only what needs it</h3><p>Listen to the aligned lyrics and jump straight to flagged timing warnings. Drag word boundaries on the timeline and save your edits.</p></article><article><span class="step-num">03</span><h3>Find your look. Export.</h3><p>Choose portrait scroll, dual-line karaoke, or kinetic poster, then export the full song or sentence-snapped clips as 720p or 1080p MP4.</p></article></div></section>
<section class="look-section" id="the-look"><div class="page-width"><div class="section-heading"><div><p class="eyebrow">ONE SONG. DIFFERENT STAGES.</p><h2>Let the words lead.</h2></div><p>Three layouts from the actual video renderer.<br>Watch how your lyrics can move.</p></div><div class="layout-tabs" role="group" aria-label="Layout preview"><button type="button" data-demo="apple" aria-pressed="true">01 · Portrait scroll</button><button type="button" data-demo="karaoke" aria-pressed="false">02 · Dual-line karaoke</button><button type="button" data-demo="poster" aria-pressed="false">03 · Kinetic poster</button></div><div class="demo-shell" data-mode="apple"><div class="demo-stage"><div class="live-preview demo-canvas" data-preview-mode="apple" role="img" aria-label="Live lyric video sample"><p class="preview-loading">Loading studio preview…</p></div><p class="demo-label">PORTRAIT SCROLL · 9:16</p></div><div class="demo-notes"><span class="eyebrow">THE SAME ENGINE AS YOUR VIDEO</span><h3 id="demo-title">Scrolling lyrics, word by word.</h3><p id="demo-description">Portrait lyrics move around the active line, with softened edges and a highlight that follows each word’s timing.</p><p class="fine">Live output from the studio’s video component. Original sample text and synthetic word timings; silent demonstration, not an automatic alignment accuracy test.</p><button class="text-link" id="demo-replay" type="button">Play sample <span aria-hidden="true">▷</span></button><p id="demo-playback-status" class="fine" role="status" aria-live="polite">Paused sample · no audio</p><a class="text-link" href="/app">Try free, no card required <span aria-hidden="true">↗</span></a></div></div></div></section>
{spec_table('TECHNICAL SPECIFICATIONS', 'Built for accurate lyric timing and clean exports.', home_specs())}
{related_guides('/')}
<section class="faq page-width" id="faq"><p class="eyebrow">BEFORE YOU PRESS PLAY</p><h2>Questions, answered plainly.</h2>{support_line()}{faq(shared_product_faq())}</section>
<section class="bottom-cta page-width"><p class="eyebrow">YOU MADE THE MUSIC. NOW MAKE IT SEEN.</p><h2>A new stage<br>for your next song.</h2><div class="actions"><a class="button primary" href="/app">Try free, no card required <span aria-hidden="true">↗</span></a><a class="text-link" href="/pricing">See pricing ↗</a></div><p class="fine">{facts["free"]} free credits after email verification or Google sign-in, {facts["free_songs"]}. No card required.</p></section>'''


def landing_page(
    *,
    path,
    eyebrow,
    title_html,
    lead,
    answer_heading,
    answer_summary,
    steps,
    specs,
    extra_faq=(),
    preview_mode='apple',
    preview_ratio='9:16',
):
    facts = plain_credit_facts()
    step_html = ''.join(
        f'<article><span class="step-num">0{index}</span><h3>{heading}</h3><p>{body}</p></article>'
        for index, (heading, body) in enumerate(steps, 1)
    )
    faq_items = list(extra_faq) + shared_product_faq()
    return f'''<section class="hero page-width"><div class="hero-copy"><p class="eyebrow"><span class="live-dot"></span> {eyebrow}</p><h1>{title_html}</h1><p class="lead">{lead}</p><div class="actions"><a class="button primary" href="/app">Try free, no card required <span aria-hidden="true">↗</span></a><a class="text-link" href="#how-it-works">How it works <span aria-hidden="true">↓</span></a></div><p class="fine">{facts["free"]} free credits after email verification or Google sign-in, {facts["free_songs"]}. No card required. <a href="/contact">Contact support</a></p></div>
{hero_media(preview_mode, preview_ratio)}</section>
{answer_box('QUICK SUMMARY', answer_heading, answer_summary)}
<section class="workflow page-width" id="how-it-works"><div class="section-title"><p class="eyebrow">THREE STEPS</p><h2>From the song<br>to an MP4.</h2></div><div class="steps">{step_html}</div></section>
{spec_table('SPECIFICATIONS', 'Supported formats, alignment options, and exports.', specs)}
{related_guides(path)}
<section class="faq page-width" id="faq"><p class="eyebrow">BEFORE YOU PRESS PLAY</p><h2>Questions, answered plainly.</h2>{support_line()}{faq(faq_items)}</section>
<section class="bottom-cta page-width"><h2>Try it on your next song.</h2><div class="actions"><a class="button primary" href="/app">Try free, no card required <span aria-hidden="true">↗</span></a><a class="text-link" href="/pricing">See pricing ↗</a></div></section>'''


def pricing_page():
    facts = plain_credit_facts()
    billing_faq = [
        ('What does one credit buy?', f'A credit is a usage unit, not a second of video and not cash. Aligning one song is {facts["alignment"]} credits, including vocal separation and word-level timing. Unlocking browser video exports for that song is {facts["export"]} credits. Together that is {facts["song"]} credits, {facts["per_song"]} on the Creator plan (${facts["creator_price"]} for {facts["creator_credits"]} credits). Further browser exports of an unlocked song are 0 credits. Cloud server rendering, when you choose it, uses compute credits.'),
        ('How do credit reservations and expiry work?', faq_answer(shared_product_faq(), 'How do credit reservations and expiry work?')),
        ('Can I buy credits without a subscription?', 'Credit purchases are currently available only with a monthly subscription. The starting {0} credits are issued only after email verification, or with Google sign-in, and do not require a card.'.format(facts['free'])),
        ('Can I cancel my subscription?', 'Yes. Sign in, open Quota & Credits, and choose Cancel renewal to use the secure billing portal. Cancellation and refunds are different: see our <a href="/refunds">refund policy</a> for payment assistance.'),
        ('What happens if an export fails?', 'The application releases the reservation for a failed job. Monthly credits that have already expired cannot be converted into permanent credits. If a completed file is missing or unusable, <a href="/contact">contact support</a>.'),
        ('Do I need to own the music?', faq_answer(shared_product_faq(), 'Do I need to own the music?')),
        ('How do I pay?', 'Sign in to the studio and select a package in Quota & Credits. When purchases are enabled, checkout is hosted by the secure payment provider identified before you pay. The final total, applicable taxes and supported payment methods are shown there.'),
        ('Do the previews match exported videos?', 'The public pages use the same video component and layout code as Motion Studio and its exports. They show original sample lyrics with synthetic timings, without audio. Your own song, timing, palette and design settings determine your result.'),
    ]
    return f'''<section class="pricing-hero page-width"><p class="eyebrow">YOUR MUSIC. YOUR PACE.</p><h1>Small release?<br><em>Big plans?</em></h1><p class="lead">A song is {facts["song"]} credits: {facts["alignment"]} to align the lyrics and separate the vocal, {facts["export"]} to unlock browser exports. On Creator that is {facts["per_song"]}. New accounts get {facts["free"]} free credits after email verification or Google sign-in, {facts["free_songs"]}, and no card is required.</p><div class="actions"><a class="button primary" href="/app">Try free, no card required <span aria-hidden="true">↗</span></a><a class="text-link" href="#faq">Credit rules <span aria-hidden="true">↓</span></a></div></section><section class="price-grid page-width" aria-label="Monthly subscription plans">{pricing_cards()}</section>
<section class="pricing-notes page-width"><h2>About {about_dollars((creator_plan()["price_cents"] / 100) / (creator_plan()["credits"] / facts["song"]))} a song.</h2><div><p>Every song uses two steps: <strong>{facts["alignment"]} credits for lyric timing and vocal separation</strong>, then <strong>{facts["export"]} credits to unlock video exports</strong> for that song. Once unlocked, further <strong>browser exports</strong> of that song (16:9, 9:16, other layouts, and clips) are <strong>0 credits</strong>. Cloud server rendering, when you select it, uses compute credits.</p><p>Creator is {facts["creator_credits"]} credits, {facts["creator_songs"]} songs, <strong>{facts["per_song"]}</strong>. Pro and Studio buy more credits for the same editor. The studio shows the quote again before a paid task.</p><p class="fine">Reservation, settlement, and expiry rules are in the FAQ below. A subscription does not grant rights to third-party music.</p>{support_line()}</div></section>
<section class="faq page-width" id="faq"><p class="eyebrow">BEFORE YOU PRESS PLAY</p><h2>A few useful answers.</h2>{faq(billing_faq)}</section><section class="compact-cta page-width"><h2>Ready to find your flow?</h2><a class="button primary" href="/app">Try free, no card required ↗</a></section>'''


def write_sitemap():
    urls = '\n'.join(f'  <url><loc>{CANONICAL_ORIGIN}{path}</loc></url>' for path in SITEMAP_PATHS)
    (FRONTEND / 'sitemap.xml').write_text(
        f'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n{urls}\n</urlset>\n'
    )


def write_llms_txt():
    facts = plain_credit_facts()
    max_mb = env_int('MAX_UPLOAD_SIZE_MB')
    plans = [p for p in catalog() if p.get('kind') == 'subscription']
    plan_lines = []
    for p in plans:
        name = p['name'].split(' (', 1)[0]
        price = f"{p['price_cents'] / 100:.2f}"
        songs = song_count_phrase(p['credits'], facts['song'])
        extra = f" (~{facts['per_song_amount']} per song)" if p['id'] == 'creator_monthly_v2' else ''
        plan_lines.append(f"- **{name} Plan**: ${price}/month for {p['credits']:,} monthly credits ({songs} songs{extra}).")
    plan_section = '\n'.join(plan_lines)

    llms_text = f"""# Fovea Studio

> Word-level lyric alignment studio and animated lyric video maker. Bring your song and lyrics.

Fovea Studio (https://fovea.si) separates vocals, aligns lyrics to audio at the word level, lets creators inspect and drag word timing boundaries on an interactive timeline, and exports synchronized MP4 lyric videos in 16:9 or 9:16.

## Core Lyric Alignment & Video Capabilities
- **Vocal Separation & Word-Level Alignment**: Isolates vocals before aligning each word to the singing track (or skips separation for clean vocal stems).
- **Interactive Word-Boundary Timeline Editor**: Audition synced playback and drag individual sentence or word boundaries without re-entering lyrics.
- **Timing Anomaly Review**: Automatically flags overlapping timestamps, inverted intervals, short compressed words, long intra-line gaps, and stretched tail words for quick manual review.
- **Multilingual Alignment**: Supports auto-detect as well as explicit English, Chinese, Japanese, and Korean lyric alignment.
- **Input Formats**: Upload MP3, WAV, or FLAC audio (up to {max_mb} MB) or paste a public song link; paste plain text or upload TXT or LRC lyric files.
- **9:16 Portrait Scroll & Social Safe Areas**: Fluid portrait scrolling lyrics framed inside verified 9:16 safe bounds (14%–76% vertical, 8%–86% horizontal) so platform overlays do not cover words.
- **Dual-Line Karaoke (KTV) & Kinetic Posters**: Alternating 16:9 karaoke sweeps and animated multi-line typography layouts driven by the same edited word timings.
- **Sentence-Snapped Excerpts & MP4 Export**: Select full songs or chorus/verse clips snapped to sentence boundaries, then export 720p fast drafts or 1080p HD MP4s directly in modern browsers via WebCodecs (with cloud rendering fallback).

## Who Is It For
- **Independent Musicians & Songwriters**: Turn finished tracks and lyrics into release-ready lyric videos without manual keyframing.
- **Karaoke & Multilingual Creators**: Sync English, Chinese, Japanese, and Korean songs with clean vocal separation and editable word highlights.
- **Short-Form Music Promoters**: Export 9:16 clips framed for social feeds alongside 16:9 widescreen videos from a single alignment.

## Pricing & Credits
- **Free Trial**: {facts['free']} free permanent credits upon sign-up and email verification, or with Google sign-in (makes {facts['free_songs']}). No credit card required.
{plan_section}
- **Per-Song Cost**: {facts['song']} credits per song — {facts['alignment']} credits for audio-to-lyric alignment (including vocal separation), and {facts['export']} credits for motion video browser exports of that song (subsequent browser exports in any layout or ratio are 0 credits).

## Key Links
- [Home](https://fovea.si/)
- [Word-Level Lyric Alignment & Editor](https://fovea.si/lyric-alignment)
- [LRC to MP4 Lyric Video Maker](https://fovea.si/lrc-to-video)
- [Karaoke Lyric Video Maker](https://fovea.si/karaoke)
- [9:16 Vertical Lyric Video Maker](https://fovea.si/vertical-lyric-video)
- [Multilingual EN/ZH/JA/KO Lyric Sync](https://fovea.si/multilingual-lyric-sync)
- [Pricing & Plans](https://fovea.si/pricing)
- [Web Workspace / Studio](https://fovea.si/app)
- [Contact & Support](https://fovea.si/contact)
- [Terms of Service](https://fovea.si/terms)
- [Privacy Policy](https://fovea.si/privacy)
- [Refund Policy](https://fovea.si/refunds)
"""
    (FRONTEND / 'llms.txt').write_text(llms_text.strip() + '\n')


def build():
    facts = plain_credit_facts()
    max_mb = env_int('MAX_UPLOAD_SIZE_MB')

    home_faq = shared_product_faq()
    (FRONTEND / 'index.html').write_text(shell(
        'Word-level lyric alignment & lyric video maker',
        f'Upload your track and lyrics, or paste a public song link. Separate vocals, align each word automatically, edit word timing, and export a 16:9 or 9:16 MP4. {facts["free"]} free credits after email verification or Google sign-in, {facts["free_songs"]}, no card required.',
        home_page(),
        extra_json_ld=[faq_json_ld(home_faq)],
    ))

    (FRONTEND / 'pricing.html').write_text(shell(
        'Pricing',
        f'Monthly plans for lyric alignment and lyric videos. A song is {facts["song"]} credits, {facts["per_song"]} on Creator. {facts["free"]} free credits after email verification or Google sign-in cover {facts["free_songs"]}, no card required.',
        pricing_page(),
        page='pricing',
        extra_json_ld=[
            faq_json_ld([
                ('What does one credit buy?', f'A credit is a usage unit, not a second of video and not cash. Aligning one song is {facts["alignment"]} credits, including vocal separation and word-level timing. Unlocking browser video exports for that song is {facts["export"]} credits. Together that is {facts["song"]} credits, {facts["per_song"]} on the Creator plan (${facts["creator_price"]} for {facts["creator_credits"]} credits). Further browser exports of an unlocked song are 0 credits. Cloud server rendering, when you choose it, uses compute credits.'),
                ('How do credit reservations and expiry work?', faq_answer(shared_product_faq(), 'How do credit reservations and expiry work?')),
                ('Can I buy credits without a subscription?', f'Credit purchases are currently available only with a monthly subscription. The starting {facts["free"]} credits are issued only after email verification, or with Google sign-in, and do not require a card.'),
                ('Can I cancel my subscription?', 'Yes. Sign in, open Quota & Credits, and choose Cancel renewal to use the secure billing portal. Cancellation and refunds are different: see our refund policy for payment assistance.'),
                ('What happens if an export fails?', 'The application releases the reservation for a failed job. Monthly credits that have already expired cannot be converted into permanent credits. If a completed file is missing or unusable, contact support.'),
                ('Do I need to own the music?', faq_answer(shared_product_faq(), 'Do I need to own the music?')),
            ]),
            breadcrumb_json_ld('Pricing', f'{CANONICAL_ORIGIN}/pricing'),
        ],
    ))

    karaoke_steps = [
        ('Bring the song and the words', 'Upload MP3, WAV, or FLAC and your lyrics, or paste a public song link. Vocal separation runs with alignment unless you skip it because the file is already vocals.'),
        ('Choose the karaoke layout', 'Dual-line karaoke is the 16:9 layout: two lines near the bottom, with a highlight that follows each word. Portrait scroll and kinetic posters use the same timings.'),
        ('Export when the words sit right', 'Preview is free. The first video unlock for a song spends export credits; later browser exports of that song do not. Cloud rendering is separate when you choose it.'),
    ]
    karaoke_extra_faq = [
        ('Can I edit karaoke word timing after alignment?', 'Yes. Before exporting, open the lyric editor to listen to the separated vocal and drag any word start or end boundary until the sweep highlight hits right on the beat.'),
    ]
    (FRONTEND / 'karaoke.html').write_text(shell(
        'Karaoke lyric video maker',
        'Make a karaoke video from your audio and lyrics. Dual-line word highlighting, editable timing, vocal separation, and MP4 export in 16:9 or 9:16. Try free, no card required.',
        landing_page(
            path='/karaoke',
            eyebrow='KARAOKE LYRIC VIDEO MAKER',
            title_html='Karaoke videos<br>with a highlight<br><em>on every word.</em>',
            lead='Upload your track and lyrics, or paste a public song link. The dual-line layout highlights each word as it is sung. You can correct the timing, then export a 16:9 or 9:16 MP4.',
            answer_heading='How Fovea Studio builds word-synced karaoke videos',
            answer_summary='Fovea Studio separates vocals from your MP3, WAV, or FLAC track, aligns your plain text, TXT, or LRC lyrics at the word level, highlights any suspicious timing gaps for quick timeline correction, and exports a dual-line 16:9 or portrait 9:16 karaoke MP4 directly in your browser.',
            steps=karaoke_steps,
            specs=[
                ('Karaoke layout', '16:9 dual-line alternating display with smooth word-by-word color sweep.'),
                ('Vocal separation', 'Automatic stem separation prior to alignment; optional skip for acapella stems.'),
                ('Manual timing edits', 'Interactive word-boundary timeline editor with automated anomaly review.'),
                ('Languages', 'Auto-detect, English, Chinese, Japanese, and Korean.'),
                ('Export formats', '720p or 1080p MP4 in browser (WebCodecs) or cloud server fallback.'),
            ],
            extra_faq=karaoke_extra_faq,
            preview_mode='karaoke',
            preview_ratio='16:9',
        ),
        page='karaoke',
        extra_json_ld=[
            howto_json_ld('How to make a word-synced karaoke lyric video', 'Upload audio and lyrics, separate vocals, align and refine word timing, and export a dual-line karaoke MP4.', karaoke_steps),
            faq_json_ld(karaoke_extra_faq + shared_product_faq()),
            breadcrumb_json_ld('Karaoke lyric video maker', f'{CANONICAL_ORIGIN}/karaoke'),
        ],
    ))

    alignment_steps = [
        ('Upload audio and lyrics', f'Bring an MP3, WAV, or FLAC track (up to {max_mb} MB) and paste lyrics or upload TXT/LRC. Vocals are separated automatically before alignment so dense mixes align more cleanly.'),
        ('Review flagged words and drag boundaries', 'Fovea Studio inspects the aligned timeline for overlaps, compressed words, long intra-line gaps, and stretched tails. Jump straight to flagged lines, listen, and drag word boundaries.'),
        ('Save alignment and export video', 'Lock in your corrected word timings once, then render portrait scroll, dual-line karaoke, or kinetic poster MP4s in 16:9 or 9:16 without re-aligning.'),
    ]
    alignment_extra_faq = [
        ('How does vocal separation help lyric alignment?', 'Drums, bass, and heavy accompaniment often mask vocal attacks. Separating the vocal track before running alignment gives cleaner word boundaries, and you can skip separation if your file is already vocals only.'),
        ('What timing anomalies does the editor flag?', 'The timing review bar flags timestamp overlaps, inverted intervals, unusually short compressed words, long gaps inside a line, stretched tail words, and uncertain compound tokens so you can inspect only what needs fixing.'),
        ('Do I lose my manual edits if I switch video layouts?', 'No. Your saved word timings are stored independently from visual presets, so you can export 9:16 portrait scroll, 16:9 karaoke, and kinetic posters from the same corrected alignment.'),
    ]
    (FRONTEND / 'lyric-alignment.html').write_text(shell(
        'Word-level lyric alignment & timing editor',
        'Align lyrics to audio word by word after vocal separation. Review flagged timing anomalies, drag word boundaries on an interactive timeline, and export synced MP4 videos.',
        landing_page(
            path='/lyric-alignment',
            eyebrow='WORD-LEVEL LYRIC ALIGNMENT',
            title_html='Align every word<br>and fine-tune<br><em>any beat.</em>',
            lead='Stop nudging whole sentences by hand. Fovea Studio separates vocals, aligns your lyrics to every word, flags rough spots for quick review, and lets you drag exact word boundaries.',
            answer_heading='Word-level alignment plus non-destructive manual editing',
            answer_summary='Unlike black-box lyric generators that lock you out of timing fixes, Fovea Studio pairs vocal separation and automatic word-level alignment with an interactive boundary editor and automated timing anomaly checks across English, Chinese, Japanese, and Korean tracks.',
            steps=alignment_steps,
            specs=[
                ('Alignment granularity', 'Word-level start and end timestamps across every line of lyrics.'),
                ('Timing anomaly checks', 'Detects overlaps, inverted intervals, compressed words, long intra-line gaps, and stretched tails.'),
                ('Non-destructive editing', 'Valid aligned timestamps stay untouched; drag only the word boundaries you want to adjust.'),
                ('Supported inputs', f'MP3, WAV, FLAC (up to {max_mb} MB) + plain text, TXT, or LRC lyrics.'),
                ('Languages', 'Auto-detect, English, Chinese, Japanese, and Korean.'),
            ],
            extra_faq=alignment_extra_faq,
            preview_mode='apple',
            preview_ratio='9:16',
        ),
        page='lyric-alignment',
        extra_json_ld=[
            howto_json_ld('How to align lyrics word by word and edit timing', 'Upload audio and lyrics, inspect flagged timing anomalies, drag word boundaries, and export an MP4.', alignment_steps),
            faq_json_ld(alignment_extra_faq + shared_product_faq()),
            breadcrumb_json_ld('Word-level lyric alignment & timing editor', f'{CANONICAL_ORIGIN}/lyric-alignment'),
        ],
    ))

    lrc_steps = [
        ('Upload your track and LRC or TXT file', 'Drop in your MP3, WAV, or FLAC audio alongside an existing LRC or plain TXT lyric file—or paste text directly.'),
        ('Upgrade to editable word-level timing', 'Vocal separation and word alignment map each individual word inside every line, and the timeline editor lets you adjust any boundary by ear.'),
        ('Pick a layout and export MP4', 'Choose dual-line karaoke (16:9), portrait scroll (9:16), or kinetic poster, then export a 720p draft or 1080p MP4 straight from your browser.'),
    ]
    lrc_extra_faq = [
        ('Can I start with a line-level LRC file and get word-level highlights?', 'Yes. Upload your LRC file with your audio track and run alignment to generate word-level timestamps inside each line, then adjust any word boundary before exporting.'),
        ('What if my lyrics are only in a plain TXT file or clipboard?', 'Both TXT uploads and pasted lyrics work the same way. Fovea Studio aligns the text against your separated vocal track and preserves your line breaks.'),
    ]
    (FRONTEND / 'lrc-to-video.html').write_text(shell(
        'LRC to MP4 lyric video maker',
        'Convert an audio track and LRC or TXT lyrics into a word-synced MP4 lyric video. Refine word timing on a timeline and export in 16:9 or 9:16.',
        landing_page(
            path='/lrc-to-video',
            eyebrow='LRC & TXT TO MP4 CONVERTER',
            title_html='Turn LRC lyrics<br>into a synced<br><em>MP4 video.</em>',
            lead='Already have an LRC or TXT lyric file? Pair it with your MP3, WAV, or FLAC track to generate word-level timing, refine any boundary, and export a 16:9 or 9:16 MP4.',
            answer_heading='From LRC or TXT lyrics to word-synced MP4 in three steps',
            answer_summary='Upload your MP3, WAV, or FLAC track together with an LRC or TXT file, let Fovea Studio align every word after vocal separation, fine-tune any timing on the timeline, and export a 720p or 1080p MP4 in portrait or widescreen.',
            steps=lrc_steps,
            specs=[
                ('Lyric file formats', 'LRC, TXT, or plain pasted text.'),
                ('Audio formats', f'MP3, WAV, or FLAC up to {max_mb} MB, or a public song link.'),
                ('Timing output', 'Word-level timing with drag-to-edit boundaries and timing review bar.'),
                ('Video styles', '16:9 dual-line karaoke, 9:16 portrait scroll, and kinetic poster.'),
                ('Resolution profiles', '720p fast draft or 1080p full HD MP4 via browser WebCodecs or cloud render.'),
            ],
            extra_faq=lrc_extra_faq,
            preview_mode='karaoke',
            preview_ratio='16:9',
        ),
        page='lrc-to-video',
        extra_json_ld=[
            howto_json_ld('How to convert LRC and audio to a word-synced MP4 video', 'Upload audio and LRC lyrics, align word timing, refine boundaries, and export an MP4.', lrc_steps),
            faq_json_ld(lrc_extra_faq + shared_product_faq()),
            breadcrumb_json_ld('LRC to MP4 lyric video maker', f'{CANONICAL_ORIGIN}/lrc-to-video'),
        ],
    ))

    vertical_steps = [
        ('Align the track once', 'Upload your song and lyrics to separate vocals and generate word-level timestamps across the full track.'),
        ('Pick a chorus or sentence-snapped clip', 'Use smart excerpt recommendations or step line by line; clip start and end times snap to full sentence boundaries so words never cut off mid-phrase.'),
        ('Preview safe zones and export 9:16 MP4', 'Toggle the portrait safe-area overlay (14%–76% vertical, 8%–86% horizontal), choose 720p draft or 1080p HD, and export straight from your browser.'),
    ]
    vertical_extra_faq = [
        ('What are the 9:16 vertical safe zones in Fovea Studio?', 'Portrait scroll layouts keep active lyrics inside 14%–76% vertically and 8%–86% horizontally, leaving room for top search bars, bottom captions, and right-side social buttons.'),
        ('Can I export a 15-to-30-second chorus clip instead of the full song?', 'Yes. Choose a recommended excerpt or adjust sentence boundaries to snap your clip cleanly to complete lines, and export multiple 9:16 or 16:9 clips from an unlocked song for 0 extra browser export credits.'),
    ]
    (FRONTEND / 'vertical-lyric-video.html').write_text(shell(
        '9:16 vertical lyric video maker with safe zones',
        'Create 9:16 portrait scrolling lyric videos framed inside social safe zones. Align words automatically, snap clips to full sentences, and export 720p or 1080p MP4.',
        landing_page(
            path='/vertical-lyric-video',
            eyebrow='9:16 VERTICAL LYRIC VIDEO MAKER',
            title_html='Portrait lyrics<br>framed inside<br><em>safe zones.</em>',
            lead='Scrolling 9:16 lyric videos built so captions, search bars, and side buttons never cover your words. Snap chorus clips to full sentences and export 720p or 1080p MP4.',
            answer_heading='Portrait scrolling lyrics built for short-form screens',
            answer_summary='Fovea Studio aligns your lyrics word by word, frames 9:16 portrait scroll layouts inside verified 14%–76% vertical and 8%–86% horizontal safe bounds, snaps promotional clips to whole sentence boundaries, and exports 720p or 1080p MP4s in your browser.',
            steps=vertical_steps,
            specs=[
                ('Aspect ratio', '9:16 portrait (720×1280 fast draft or 1080×1920 full HD), plus 16:9 widescreen.'),
                ('Safe area bounds', '14%–76% vertical and 8%–86% horizontal with toggleable preview guide lines.'),
                ('Clip selection', 'Section-aware excerpt picks with sentence-boundary snapping and instant audition.'),
                ('Visual presets', 'Curated themes combining blurred cover glow, palette, and active word highlight.'),
                ('Re-export cost', 'Once a song is unlocked, additional browser clips and ratios cost 0 credits.'),
            ],
            extra_faq=vertical_extra_faq,
            preview_mode='apple',
            preview_ratio='9:16',
        ),
        page='vertical-lyric-video',
        extra_json_ld=[
            howto_json_ld('How to make a 9:16 vertical lyric video with safe zones', 'Align lyrics word by word, select a sentence-snapped clip, preview safe areas, and export 9:16 MP4.', vertical_steps),
            faq_json_ld(vertical_extra_faq + shared_product_faq()),
            breadcrumb_json_ld('9:16 vertical lyric video maker with safe zones', f'{CANONICAL_ORIGIN}/vertical-lyric-video'),
        ],
    ))

    multi_steps = [
        ('Choose auto-detect or EN / ZH / JA / KO', 'Upload your MP3, WAV, or FLAC track and paste your lyrics in English, Chinese, Japanese, or Korean—or leave language on auto-detect.'),
        ('Separate vocals and inspect word timing', 'Vocal separation clears backing instruments before alignment. Listen through and drag any word or character boundary where phrasing lingers or overlaps.'),
        ('Export karaoke or portrait scroll MP4', 'Render dual-line 16:9 karaoke or 9:16 portrait scroll with clean typography for Latin and CJK scripts.'),
    ]
    multi_extra_faq = [
        ('Which languages can I select explicitly before alignment?', 'You can set the aligner to auto-detect from the lyric text, or explicitly choose English, Chinese, Japanese, or Korean before starting alignment.'),
        ('Can I fix timing on individual CJK or English words after alignment?', 'Yes. Both CJK units and English words appear as editable blocks on the timeline, and the timing review bar highlights compressed words or long gaps so you can fine-tune them quickly.'),
    ]
    (FRONTEND / 'multilingual-lyric-sync.html').write_text(shell(
        'English, Chinese, Japanese & Korean lyric alignment',
        'Align English, Chinese, Japanese, and Korean song lyrics word by word after vocal separation. Edit timing on a visual timeline and export 16:9 or 9:16 MP4.',
        landing_page(
            path='/multilingual-lyric-sync',
            eyebrow='EN · ZH · JA · KO LYRIC ALIGNMENT',
            title_html='Word-level sync<br>for English &amp; CJK<br><em>lyrics.</em>',
            lead='Many subtitle tools break on Chinese, Japanese, or Korean songs. Fovea Studio includes explicit EN, ZH, JA, and KO alignment modes plus manual word-boundary editing.',
            answer_heading='Dedicated alignment for English, Chinese, Japanese, and Korean tracks',
            answer_summary='Fovea Studio supports automatic language detection and explicit alignment modes for English, Chinese, Japanese, and Korean songs, combining vocal separation, editable word-level timeline boundaries, and 16:9 karaoke or 9:16 portrait MP4 exports.',
            steps=multi_steps,
            specs=[
                ('Explicit languages', 'English (EN), Chinese (ZH), Japanese (JA), Korean (KO), plus auto-detect.'),
                ('Vocal separation', 'Separates vocals before alignment; skippable for clean acapella tracks.'),
                ('Timing editor', 'Audition playback and drag individual word or token boundaries on the timeline.'),
                ('Lyric inputs', 'Plain text paste, TXT, or LRC files.'),
                ('Layouts & export', 'Dual-line karaoke (16:9), portrait scroll (9:16), and kinetic poster in 720p or 1080p MP4.'),
            ],
            extra_faq=multi_extra_faq,
            preview_mode='karaoke',
            preview_ratio='16:9',
        ),
        page='multilingual-lyric-sync',
        extra_json_ld=[
            howto_json_ld('How to align English, Chinese, Japanese, and Korean song lyrics', 'Select your language or auto-detect, separate vocals, refine word timing, and export an MP4.', multi_steps),
            faq_json_ld(multi_extra_faq + shared_product_faq()),
            breadcrumb_json_ld('English, Chinese, Japanese & Korean lyric alignment', f'{CANONICAL_ORIGIN}/multilingual-lyric-sync'),
        ],
    ))

    for stale in ('suno-lyric-video.html', 'zh.html'):
        leftover = FRONTEND / stale
        if leftover.exists():
            leftover.unlink()

    policies = {
        'contact': ('Contact & support', '''<p class="lead">Questions about your song, credits or subscription?</p><h2>Email support</h2><p>For account, billing, refund or privacy questions, email <a href="mailto:support@fovea.si">support@fovea.si</a>. Include a brief description and, for payment questions, the approximate transaction date or order identifier. Never send passwords, full card numbers, CVV codes or identity documents.</p><h2>Report a software issue</h2><p>You can also search or report a technical issue on the <a href="https://github.com/AFeiYA/m2v/issues" target="_blank" rel="noopener noreferrer">project issue tracker ↗</a>. GitHub issues are public and may require a GitHub account. Keep account details, payment receipts and private song links out of public tickets; use email for private assistance.</p><h2>Billing self-service</h2><p>Sign in and open <a href="/app#credits-section">Quota & Credits</a> to view payment history, retrieve available receipts or manage a subscription in the hosted billing portal.</p><p>For payment-provider questions, you can also use <a href="https://www.paddle.com/help" target="_blank" rel="noopener noreferrer">Paddle support ↗</a>. A cancellation request stops future renewals; it is not automatically a refund request.</p>'''),
        'terms': ('Terms of service', '''<p>Last updated: October 28, 2026.</p><p>These terms describe use of Fovea Studio, a visual music, character motion and lyric video creation service. Use the service only if you can accept these terms and are legally permitted to do so. Questions can be raised through our <a href="/contact">support channel</a>.</p><h2>Your account and content</h2><p>Keep your account secure. You are responsible for having permission to upload, import, process and publish music, lyrics, artwork and other materials. Public access to content does not establish ownership. The service does not grant music licences or permission to bypass another platform’s restrictions.</p><p>You retain your rights to your content. You permit the processing and storage needed to provide the functions you request. Do not upload unlawful content or use the service to infringe others’ rights, impersonate people or interfere with the service.</p><h2>Credits and subscriptions</h2><p>Applicable prices are shown before checkout and before paid processing. Monthly subscriptions renew until cancelled through the billing portal. Subscription credits expire each billing period and do not roll over. Credits are service usage units and are not transferable cash.</p><p>Subscriptions do not include unlimited rendering, extra storage or guaranteed turnaround. Failed jobs release credit reservations subject to expiry rules. Pricing changes are not permission to retroactively charge completed work. See <a href="/pricing">pricing</a> and the <a href="/refunds">refund policy</a>.</p><h2>Results and availability</h2><p>Automatic alignment can make mistakes. Review timing, text, artwork and your export before publishing. Processing time and browser export support depend on the input and device. We do not guarantee uninterrupted service, perfect alignment or indefinite file storage; keep independent copies of important originals and completed work.</p><h2>Payments and support</h2><p>When enabled, payments are processed through the hosted checkout and applicable purchase terms of the provider shown before you pay. When Paddle is used, Paddle acts as Merchant of Record. Checkout displays the final price and any applicable taxes. Cancellation stops future renewals; contact support separately about a refund.</p><h2>Changes and mandatory rights</h2><p>We may update these terms and identify their effective date here. Changes do not remove rights that applicable law requires us to provide. Nothing here excludes non-waivable consumer rights or liability that cannot legally be excluded.</p>'''),
        'privacy': ('Privacy policy', '''<p>Last updated: October 28, 2026.</p><p>This policy explains the data used to operate Fovea Studio. For questions, see <a href="/contact">Contact & support</a>. Do not send sensitive personal information through public support tickets.</p><h2>What the service processes</h2><ul><li>Account information: login identifiers, email and display name supplied by your sign-in method.</li><li>Creative material: song links, uploaded audio, lyrics, artwork, timing edits, design settings and generated files.</li><li>Service records: job status, credit reservations and ledger entries, purchase identifiers, subscription status and error information needed to operate and troubleshoot the service.</li></ul><h2>Why and where data is used</h2><p>We use this information to authenticate you, process requested media, save projects, deliver files, account for credits and provide support. The current service uses Firebase Authentication for login, a backend database for account and task records, and object storage such as Cloudflare R2 for media. Hosting and processing providers may operate in countries other than yours.</p><p>Features that request an external AI or media service may send the inputs required for that operation to the configured provider. Do not submit confidential material unless you are comfortable with that processing.</p><h2>Payments</h2><p>The payment provider identified at checkout handles payment credentials. When Paddle is used, it acts as Merchant of Record and its privacy policy also applies. Our application stores transaction and subscription identifiers and credit-related records; it does not collect your full card number or CVV. The payment provider’s own privacy policy also applies.</p><h2>Browser storage and analytics</h2><p>The studio uses browser storage for login session information, preferences, media caches and local edits. Shared devices should be signed out after use. Hosting providers may collect technical access and security information; Cloudflare Web Analytics may be enabled by the hosting configuration. The public pages do not require you to sign in to read product or pricing information.</p><h2>Retention and deletion</h2><p>Files and records are retained as needed to provide the service and meet operational, security and applicable recordkeeping requirements. Deleting an item in the app does not necessarily immediately remove associated backups or financial records. Keep your own copies; the service is not a permanent archival service.</p><p>Use the available project and export management controls to manage files. For account information, access, correction or deletion requests, email support@fovea.si using your account email where possible. Do not publish account details in a public ticket.</p>'''),
        'refunds': ('Refund & cancellation policy', '''<p>Last updated: October 28, 2026.</p><h2>Cancel a monthly subscription</h2><p>Sign in, open <a href="/app#credits-section">Quota & Credits</a>, and choose Cancel renewal. Use the hosted billing portal to cancel future renewals and review the effective date. Current monthly credits remain subject to the paid billing period’s expiry.</p><h2>Failed processing is handled in credits</h2><p>A failed task releases its credit reservation under the application’s expiry rules. This is a credit adjustment, not a cash refund. Expired monthly credits cannot become permanent credits through a failed job.</p><h2>Request payment assistance or a refund</h2><p>If you were charged twice, did not receive purchased credits, or cannot use a delivered result because of a service failure, contact us through <a href="/contact">Contact & support</a>. We review the transaction, credit usage and reported problem. Do not make another purchase to fix missing credits.</p><p>Refund eligibility depends on the circumstances, usage, payment-provider rules and applicable law. We do not promise an automatic refund for every purchase, and cancellation alone does not create a refund. Any mandatory withdrawal or consumer rights remain unaffected.</p><h2>What a refund changes</h2><p>Approved refunds are processed through the payment provider. The corresponding purchased credits are reversed; partial refunds can reverse a proportional amount. Credits already consumed may result in a negative balance. Refund processing time depends on the payment method and provider.</p><p>Before confirming payment, review the final price, recurring billing terms and credit expiry on <a href="/pricing">Pricing</a>.</p>'''),
    }
    for page, (title, body) in policies.items():
        content = f'<article class="policy page-width"><p class="eyebrow">FOVEA STUDIO / INFORMATION</p><h1>{title}</h1>{body}</article>'
        (FRONTEND / f'{page}.html').write_text(shell(
            title,
            f'{title} for Fovea Studio word-level lyric alignment and video creation.',
            content,
            page=page,
            extra_json_ld=[breadcrumb_json_ld(title, f'{CANONICAL_ORIGIN}/{page}')],
        ))

    write_sitemap()
    write_llms_txt()


if __name__ == '__main__':
    build()
