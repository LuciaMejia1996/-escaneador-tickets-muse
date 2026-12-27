import assert from "node:assert/strict";
import { test } from "node:test";
import { officialCheckUrl } from "../../client/src/tax-qr";

const PATH = "/wlpl/TIKE-CONT/ValidarQR?nif=B26823088&numserie=1387504-00076141&fecha=07-11-2026&importe=7.18";

test("enlaza el cotejo oficial del QR de VeriFactu", () => {
  const url = `https://www2.agenciatributaria.gob.es${PATH}`;
  assert.equal(officialCheckUrl(url), url);
  assert.equal(officialCheckUrl(url.replace("https", "http")), url);
});

test("no enlaza un QR que no es de la Agencia Tributaria", () => {
  for (const qr of [
    "",
    "texto suelto",
    `https://agenciatributaria.gob.es.falso.com${PATH}`,
    `https://falsoagenciatributaria.gob.es${PATH}`,
    `https://www2.agenciatributaria.gob.es@falso.com${PATH}`,
    "javascript:alert(1)//www2.agenciatributaria.gob.es/ValidarQR",
    "https://www2.agenciatributaria.gob.es/otra",
  ]) {
    assert.equal(officialCheckUrl(qr), "", qr);
  }
});
