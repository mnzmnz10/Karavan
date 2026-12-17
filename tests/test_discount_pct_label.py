"""İndirim yüzdesi PDF'te en çok 1 ondalıkla yazılır."""
import os
import sys
from pathlib import Path

os.environ.setdefault("MONGO_URL", "mongodb://127.0.0.1:1")
os.environ.setdefault("DB_NAME", "test")
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))

import server  # noqa: E402


def _text(buf):
    import fitz
    with fitz.open(stream=buf.getvalue(), filetype="pdf") as doc:
        return "".join(p.get_text() for p in doc)


def test_label():
    assert server._pct_txt(20.02006121573292) == " (%20)"
    assert server._pct_txt(3.34) == " (%3,3)"
    assert server._pct_txt(10) == " (%10)"
    assert server._pct_txt(100) == " (%100)"
    assert server._pct_txt(0.01) == server._pct_txt(None) == ""


def test_service_pdf_pct_follows_amount():
    svc = {"customer_name": "X", "order_no": "İŞ-1", "items": [{"name": "A", "qty": 1, "unit_price": 45840}],
           "cost": 45840, "discount_amount": 1840, "discount_percent": 3.3}
    t = _text(server.PDFServiceGenerator().create_service_pdf(svc))
    assert "(%4)" in t and "3.3" not in t
