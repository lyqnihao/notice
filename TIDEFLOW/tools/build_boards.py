#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把豆瓣公开榜单抓成静态索引，供纯前端首页做「榜单行」使用。
海报同步下载到本地 assets/douban/，页面不直连豆瓣图床（豆瓣有防盗链）。
用法：python3 tools/build_boards.py
"""
import json, os, re, sys, time, urllib.parse, urllib.request
from io import BytesIO
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_JSON = os.path.join(ROOT, 'data', 'boards.json')
OUT_IMG = os.path.join(ROOT, 'assets', 'douban')
UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

BOARDS = [
    ('hot_movie', '热门电影', 'movie', '热门'),
    ('hot_tv', '热门剧集', 'tv', '热门'),
    ('hot_show', '热门综艺', 'tv', '综艺'),
    ('hot_anime', '热门动漫', 'movie', '动画'),
]
LIMIT = 20

def get(url, referer='https://movie.douban.com/', binary=False, retry=3):
    for i in range(retry):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, 'Referer': referer})
            with urllib.request.urlopen(req, timeout=15) as r:
                return r.read() if binary else json.loads(r.read().decode('utf-8'))
        except Exception as e:
            if i == retry - 1:
                print('  ! fail', url, e, file=sys.stderr)
                return None
            time.sleep(1.5)

def cover(url, sid):
    fn = os.path.join(OUT_IMG, sid + '.jpg')
    rel = 'assets/douban/%s.jpg' % sid
    if os.path.exists(fn) and os.path.getsize(fn) > 2000:
        return rel
    raw = get(url, binary=True)
    if not raw:
        return ''
    try:
        im = Image.open(BytesIO(raw)).convert('RGB')
        w = 220
        im = im.resize((w, int(im.height * w / im.width)), Image.LANCZOS)
        im.save(fn, 'JPEG', quality=72, optimize=True)
        return rel
    except Exception as e:
        print('  ! img', sid, e, file=sys.stderr)
        return ''

def main():
    os.makedirs(OUT_IMG, exist_ok=True)
    os.makedirs(os.path.dirname(OUT_JSON), exist_ok=True)
    boards = []
    for bid, name, typ, tag in BOARDS:
        q = urllib.parse.quote(tag)
        url = 'https://movie.douban.com/j/search_subjects?type=%s&tag=%s&page_limit=%d&page_start=0' % (typ, q, LIMIT)
        data = get(url)
        if not data or not data.get('subjects'):
            print('skip board', name)
            continue
        items = []
        for idx, s in enumerate(data['subjects'][:LIMIT], 1):
            title = re.sub(r'\s+', ' ', s.get('title') or '').strip()
            if not title:
                continue
            c = cover(s.get('cover') or '', s.get('id') or str(idx))
            items.append({
                'rank': idx,
                'title': title,
                'rate': s.get('rate') or '',
                'cover': c,
                'url': s.get('url') or '',
            })
            time.sleep(0.15)
        boards.append({'id': bid, 'name': name, 'tag': tag, 'items': items})
        print('%s: %d' % (name, len(items)))
    out = {'generated': time.strftime('%Y-%m-%d %H:%M'), 'boards': boards}
    with open(OUT_JSON, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print('written', OUT_JSON, os.path.getsize(OUT_JSON), 'bytes')

if __name__ == '__main__':
    main()
