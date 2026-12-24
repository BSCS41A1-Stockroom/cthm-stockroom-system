"""Shrink the fonts embedded in the borrower form template.

Every archived form is a filled copy of server/templates/LOA-Borrowers-Form.docx, so each
font byte in the template is stored again for every form. This keeps the fonts the form's
text uses, reduced to Latin letters, accents, punctuation and currency signs, and removes
the embedded fonts no text uses. The fonts stay embedded because the browser preview
(docx-preview) draws with them on devices that do not have Calibri, such as phones.

Text, layout, styles and images are copied unchanged. Run it again after replacing the
template with a new one from Word:

    python tools/slim_form_template.py <template-from-word.docx> server/templates/LOA-Borrowers-Form.docx

Needs: pip install fonttools
"""
import io
import re
import sys
import zipfile

from fontTools import subset
from fontTools.ttLib import TTFont

# Embedded faces the form's text uses (see the w:rFonts in document.xml, header1.xml and the
# Calibri default in styles.xml). A template that uses another font needs it added here.
KEEP = {
    ("Calibri", "Regular"), ("Calibri", "Bold"), ("Calibri", "Italic"), ("Calibri", "BoldItalic"),
    ("EB Garamond", "Bold"),
    ("Arial Narrow", "Regular"),
}
# Basic Latin to Latin Extended-B, combining accents, Vietnamese, punctuation, currency (peso sign
# U+20B1), letterlike, arrows, common maths and shapes. The font keeps whichever of these it has.
RANGES = [(0x20, 0x24F), (0x300, 0x36F), (0x1E00, 0x1EFF), (0x2000, 0x206F), (0x2070, 0x209F),
          (0x20A0, 0x20CF), (0x2100, 0x218F), (0x2190, 0x2199), (0x2200, 0x226F), (0x25A0, 0x25CF)]
NO_SUBSETTING = 0x0100  # OS/2 fsType bit: the licence forbids subsetting


def obfuscate(data, key):
    """ECMA-376 font obfuscation: XOR the first 32 bytes with the reversed GUID (its own inverse)."""
    guid = bytes.fromhex(re.sub(r"[{}-]", "", key))[::-1]
    return bytes(b ^ guid[i % 16] for i, b in enumerate(data[:32])) + data[32:]


def shrink(data, label):
    font = TTFont(io.BytesIO(data))
    if font["OS/2"].fsType & NO_SUBSETTING:
        raise SystemExit(f"{label}: the font's licence flags forbid subsetting.")
    # Default layout features only (kerning, ligatures, accents): the form uses no small caps or
    # old-style figures. Hinting stays, for sharp text on ordinary monitors.
    options = subset.Options(notdef_outline=True, hinting=True)
    options.drop_tables += ["meta", "TSIV"]  # metadata the subsetter cannot reduce
    worker = subset.Subsetter(options)
    worker.populate(unicodes=[c for a, b in RANGES for c in range(a, b + 1)])
    worker.subset(font)
    out = io.BytesIO()
    font.save(out)
    return out.getvalue()


def main(source, target):
    with zipfile.ZipFile(source) as z:
        parts = [(i, z.read(i.filename)) for i in z.infolist()]
    content = {i.filename: d for i, d in parts}
    rels = content["word/_rels/fontTable.xml.rels"].decode("utf8")
    files = {m[0]: "word/" + m[1] for m in re.findall(r'Id="(rId\d+)"[^>]*Target="([^"]+)"', rels)}
    kept_ids, fonts = set(), {}

    def face(match, name):
        style, rid, key = re.match(r'<w:embed(\w+) r:id="(\w+)" w:fontKey="([^"]+)"', match.group(0)).groups()
        if (name, style) not in KEEP:
            return ""
        raw = content[files[rid]]
        small = obfuscate(shrink(obfuscate(raw, key), f"{name} {style}"), key)
        kept_ids.add(rid)
        fonts[files[rid]] = small
        print(f"  {name} {style}: {len(raw):,} -> {len(small):,} bytes")
        return match.group(0)

    table = re.sub(r'<w:font w:name="([^"]+)">.*?</w:font>',
                   lambda f: re.sub(r"<w:embed\w+ [^>]*/>", lambda m: face(m, f.group(1)), f.group(0)),
                   content["word/fontTable.xml"].decode("utf8"), flags=re.S)
    if len(kept_ids) != len(KEEP):
        raise SystemExit(f"Expected {len(KEEP)} embedded faces, found {len(kept_ids)}; review KEEP.")
    rels = re.sub(r'<Relationship Id="(rId\d+)"[^>]*/>', lambda m: m.group(0) if m.group(1) in kept_ids else "", rels)

    built = io.BytesIO()
    with zipfile.ZipFile(built, "w") as z:
        for info, data in parts:
            name = info.filename
            if name.startswith("word/fonts/"):
                if name not in fonts:
                    continue
                data = fonts[name]
            elif name == "word/fontTable.xml":
                data = table.encode("utf8")
            elif name == "word/_rels/fontTable.xml.rels":
                data = rels.encode("utf8")
            elif name == "word/settings.xml" and b"<w:saveSubsetFonts/>" not in data:
                data = data.replace(b"<w:embedTrueTypeFonts/>", b"<w:embedTrueTypeFonts/><w:saveSubsetFonts/>")
            z.writestr(info, data, compress_type=info.compress_type, compresslevel=9)
    with open(target, "wb") as f:
        f.write(built.getvalue())
    print(f"{target}: {len(built.getvalue()):,} bytes")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(*sys.argv[1:])
