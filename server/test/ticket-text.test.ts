import assert from "node:assert/strict";
import { test } from "node:test";
import { isValidNif, parseTicketText } from "../src/ticket-text";

test("ticket de supermercado", () => {
  assert.deepEqual(
    parseTicketText(`
      ~~ |=
      SUPERMERCADOS EJEMPLO, S.A.
      C/ Mayor 12, 28013 Madrid
      NIF: B-12345674   Tel. 910000000
      FACTURA SIMPLIFICADA: 2174-013-693524
      12/03/2026 18:42  OP: 55123
      1 LECHE ENTERA 0,95
      2 PAN 1,10 2,20
      SUBTOTAL 3,15
      TOTAL (€) 1.003,15
      TARJETA BANCARIA 1.003,15
      IVA BASE IMPONIBLE CUOTA
      Horario 9:00 a 21:30`),
    {
      empresa: "SUPERMERCADOS EJEMPLO, S.A.",
      nif: "B12345674",
      tipo: "factura simplificada",
      numero: "2174-013-693524",
      fecha: "12-03-2026",
      hora: "18:42",
      total: "1003,15 €",
    },
  );
});

test("variantes de etiquetas y total en la línea siguiente", () => {
  const data = parseTicketText(`BAR PEPE
Calle Sol 3
12345678Z
Ticket Nº: T-000123
Fecha: 5.1.26
Hora: 9:07
TOTAL
12.50`);
  assert.equal(data.empresa, "BAR PEPE");
  assert.equal(data.nif, "12345678Z");
  assert.equal(data.numero, "T-000123");
  assert.equal(data.fecha, "05-01-2026");
  assert.equal(data.hora, "09:07");
  assert.equal(data.total, "12,50 €");
});

test("«Nº» mal leído por el OCR, en su propia línea", () => {
  for (const label of ["Nº", "Ne", "N9", "N.", "Núm."]) {
    const text = `FACTURA SIMPLIFICADA\n${label}: 2174-013-693524`;
    assert.equal(parseTicketText(text).numero, "2174-013-693524", label);
  }
});

test("lo dudoso queda vacío", () => {
  const data = parseTicketText(`Gracias por su visita
NIF: B12345678
Cliente: 12345678Z
Fecha 45/13/2026
Abierto de 9:00 a 14:00
SUBTOTAL 3,00
Factura fecha 12/03/2026`);
  assert.equal(data.nif, null);
  assert.equal(data.hora, null);
  assert.equal(data.total, null);
  assert.equal(data.numero, null);
  assert.deepEqual(
    Object.values(parseTicketText("")).filter((v) => v !== null),
    [],
  );
});

test("control del NIF, NIE y CIF", () => {
  for (const ok of ["12345678Z", "X1234567L", "B12345674", "Q2826000H"]) {
    assert.ok(isValidNif(ok), ok);
  }
  for (const bad of ["12345678A", "X1234567A", "B12345678", "1234567Z", ""]) {
    assert.ok(!isValidNif(bad), bad);
  }
});
