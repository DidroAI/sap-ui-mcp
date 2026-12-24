/**
 * SAP-256: which of SAP's messages say it saved (core/words.ts saysSaved), and when one is a step's own answer
 * (record/screen.ts newMessage, savedMessage). A batch stops on such a message and the ledger, the SDK and a replay
 * count the step as a write, whatever the guard rated it; a message that says nothing was saved, or not yet, does not.
 * Synthetic message texts in SAP's wording.
 */
import { describe, expect, test } from "bun:test";
import { saysSaved } from "../../src/core/words.js";
import { newMessage, savedMessage, statusText } from "../../src/record/screen.js";

const S = (text: string) => ({ type: "S", text });

describe("saysSaved", () => {
  test("a document posted, an order saved, a master record created or changed, in en, de, fr, es", () => {
    for (const text of [
      "Document 100000105 was posted in company code 1000",
      "Standard Order 12345 has been saved",
      "Standard PO created under the number 4500017265",
      "Material document 4900000123 posted",
      "Material 4711 changed",
      "Changes have been saved",
      "Changes have been made",
      "Document 1900000012 was parked in company code 1000",
      "Beleg 100000105 wurde im Buchungskreis 1000 gebucht",
      "Terminauftrag 12345 wurde gesichert",
      "Normalbestellung unter der Nummer 4500017265 angelegt",
      "La pièce 100000105 a été comptabilisée dans la société 1000",
      "Commande standard 12345 sauvegardée",
      "Documento 100000105 contabilizado en sociedad 1000",
      "Pedido estándar 12345 grabado",
    ])
      expect([text, saysSaved(S(text))]).toEqual([text, true]);
  });

  test("an information message and a Fiori toast (no type) count; an error, a warning or a termination never", () => {
    expect(saysSaved({ type: "I", text: "Document 100000105 was posted" })).toBe(true);
    expect(saysSaved({ text: "Purchase Order 4500001234 created" })).toBe(true);
    for (const type of ["E", "W", "A"]) expect(saysSaved({ type, text: "Document 100000105 was posted" })).toBe(false);
  });

  test("nothing saved, not yet, or a question: no", () => {
    for (const text of [
      "No changes were made",
      "Nothing was changed",
      "Data was not saved",
      "The material is being created",
      "The document can be posted",
      "Document will be posted in the background",
      "Do you want to save the changes?",
      "Daten wurden nicht gesichert",
      "Es wurden keine Daten geändert",
      "Material wird angelegt",
      "Aucune donnée modifiée",
      "Les données ne sont pas sauvegardées",
      "No se ha grabado ningún dato",
      "Document 100000105 displayed",
      "Line items are complete",
      "20 items displayed",
    ])
      expect([text, saysSaved(S(text))]).toEqual([text, false]);
  });

  test('"No." before a number is no "no"', () => {
    expect(saysSaved(S("Document No. 100000105 posted"))).toBe(true);
    expect(saysSaved(S("Doc. no 100000105 posted"))).toBe(true);
  });
});

describe("newMessage and savedMessage: the step's own answer", () => {
  test("a message that was there before the step is not its answer; another text or type is", () => {
    const posted = S("Document 100000105 was posted in company code 1000");
    expect(newMessage(posted, posted)).toBeUndefined();
    expect(savedMessage(posted, posted)).toBeUndefined();
    expect(savedMessage({ type: "W", text: "G/L account 476000 is relevant to tax; check code" }, posted)).toEqual(posted);
    expect(savedMessage(undefined, posted)).toEqual(posted);
    expect(savedMessage(S("Document 100000104 was posted in company code 1000"), posted)).toEqual(posted);
  });

  test("an error or a warning is no such answer; a message that says no save is new but not saved", () => {
    expect(newMessage(undefined, { type: "E", text: "Enter valid date" })).toBeUndefined();
    expect(newMessage(undefined, { type: "W", text: "Check the tax code" })).toBeUndefined();
    expect(newMessage(undefined, S("Line items are complete"))).toEqual(S("Line items are complete"));
    expect(savedMessage(undefined, S("Line items are complete"))).toBeUndefined();
    expect(newMessage(S("x"), undefined)).toBeUndefined();
  });

  test("statusText: as an answer says it", () => {
    expect(statusText(S("Order 12 has been saved"))).toBe("S: Order 12 has been saved");
    expect(statusText({ text: "Order 12 created" })).toBe("Order 12 created");
  });
});
