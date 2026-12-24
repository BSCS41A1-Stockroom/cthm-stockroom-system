"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const PizZip = require("pizzip");
const generateBorrowerForm = require("../generateBorrowerForm");

const TEMPLATE = path.join(__dirname, "..", "templates", "LOA-Borrowers-Form.docx");

// Every archived form stores a full copy of the template, so its size multiplies in the database.
// If this fails after a new template was saved from Word, run tools/slim_form_template.py on it.
test("the borrower form template stays small", () => {
  const { size } = fs.statSync(TEMPLATE);
  assert.ok(size < 1_000_000, `template is ${size} bytes; run tools/slim_form_template.py`);
});

test("a generated form keeps the embedded fonts its text uses", () => {
  const zip = new PizZip(generateBorrowerForm({ items: [{ description: "Knife", quantity: 1 }] }));
  const table = zip.file("word/fontTable.xml").asText();
  const targets = new Map([...zip.file("word/_rels/fontTable.xml.rels").asText()
    .matchAll(/Id="(rId\d+)"[^>]*Target="([^"]+)"/g)].map((match) => [match[1], `word/${match[2]}`]));
  const faces = [...table.matchAll(/<w:font w:name="([^"]+)">([\s\S]*?)<\/w:font>/g)].flatMap(([, name, body]) =>
    [...body.matchAll(/<w:embed(\w+) r:id="(\w+)"/g)].map(([, style, id]) => {
      assert.ok(zip.file(targets.get(id)), `${name} ${style} has no font file`);
      return `${name} ${style}`;
    }));

  assert.deepEqual(faces.sort(), ["Arial Narrow Regular", "Calibri Bold", "Calibri BoldItalic",
    "Calibri Italic", "Calibri Regular", "EB Garamond Bold"]);
  assert.equal(Object.keys(zip.files).filter((name) => /^word\/fonts\/.+/.test(name)).length, faces.length);
});
