/**
 * 0.8.2 release check (Fable OE-wda-tm-fo-compare): after a failed Web GUI start the launchpad opened no app, whatever
 * the address, and showed its home page or the app before. notOpened tells that from an app that did open.
 */
import { describe, expect, test } from "bun:test";
import { notOpened } from "../../src/fiori/driver.js";

const home = { hash: "#Shell-home", home: true, dirty: false, component: "homeApp-component" };
const po = { hash: "#PurchaseOrder-manage&/", home: false, dirty: false, component: "application-PurchaseOrder-manage-component" };

describe("notOpened: the launchpad kept the address and not the app", () => {
  test("the home page at an app's address", () => {
    expect(notOpened("#PurchaseOrder-manage", home, { ...home, hash: "#PurchaseOrder-manage" })).toBe(true);
    expect(notOpened("#Shell-startWDA?sap-ui2-wd-app-id=/SCMTMS/FRE_ORDER", home, { ...home, hash: "#Shell-startWDA?sap-ui2-wd-app-id=%2FSCMTMS%2FFRE_ORDER" })).toBe(true);
  });
  test("the app before, at another app's address", () => {
    expect(notOpened("#Shell-startWDA?sap-ui2-wd-app-id=/SCMTMS/FRE_ORDER", po, { ...po, hash: "#Shell-startWDA?sap-ui2-wd-app-id=/SCMTMS/FRE_ORDER" })).toBe(true);
  });
  test("not: the app opened, a route of the app shown, the home page asked for, an address the launchpad did not keep", () => {
    expect(notOpened("#SalesOrder-manage", po, { hash: "#SalesOrder-manage", home: false, dirty: false, component: "application-SalesOrder-manage-component" })).toBe(false);
    expect(notOpened("#PurchaseOrder-manage&/C_PurchaseOrderTP('1')", po, { ...po, hash: "#PurchaseOrder-manage&/C_PurchaseOrderTP('1')" })).toBe(false);
    expect(notOpened("#Shell-home", po, home)).toBe(false);
    // A spaces page or a work page: the launchpad's own, which it reports as its home page (S/4 lab 2026-12-18).
    const space = "#Launchpad-openFLPPage?pageId=SAP_PRC_PG_PO_PROCESSING&spaceId=SAP_PRC_SP_PURCHASING";
    expect(notOpened(space, home, { ...home, hash: space })).toBe(false);
    expect(notOpened(space, { ...home, hash: space }, { ...home, hash: space })).toBe(false);
    expect(notOpened("#Launchpad-openWorkPage?pageId=Z_PAGE", home, { ...home, hash: "#Launchpad-openWorkPage?pageId=Z_PAGE" })).toBe(false);
    expect(notOpened("#SalesOrder-manage", po, po)).toBe(false);
    // A Web GUI or Web Dynpro app has no component: not known, not taken as not opened.
    const gui = { hash: "#Shell-startGUI?sap-ui2-tcode=VA03", home: false, dirty: false };
    expect(notOpened("#Shell-startGUI?sap-ui2-tcode=VA03", gui, gui)).toBe(false);
  });
});
