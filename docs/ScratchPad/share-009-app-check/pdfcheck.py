# SHARE-009: inspect an exported report PDF offline (pymupdf, no network).
#   python -I pdfcheck.py <report.pdf> <outDir> <prefix>
# Prints JSON: page count, page size, links (any external URI), the section
# headings found on each page, and renders every page to <prefix>-page-N.png
# so pagination can be looked at.
import json
import sys

import pymupdf

pdf, out_dir, prefix = sys.argv[1:4]
HEADINGS = ['Summary', 'Health breakdown', 'Trend', 'Top hotspots', 'Key risks', 'Code quality',
            'Dependency health', 'Secrets', 'Architecture', 'AI narrative']
doc = pymupdf.open(pdf)
pages = []
for i, page in enumerate(doc):
    text = page.get_text()
    lines = [l.strip() for l in text.splitlines()]
    heads = [h for h in HEADINGS if any(l.upper() == h.upper() or l.upper().startswith(h.upper() + ' ') for l in lines)]
    links = [l.get('uri') for l in page.get_links() if l.get('uri')]
    page.get_pixmap(dpi=60).save(f'{out_dir}/{prefix}-page-{i + 1}.png')
    pages.append({'page': i + 1, 'headings': heads, 'externalLinks': links,
                  'firstLine': next((l for l in lines if l), ''), 'lastLine': next((l for l in reversed(lines) if l), '')})
r = doc[0].rect
print(json.dumps({'pages': len(doc), 'pageSizePt': [round(r.width), round(r.height)],
                  'externalLinks': sum(len(p['externalLinks']) for p in pages), 'perPage': pages}, indent=2))
