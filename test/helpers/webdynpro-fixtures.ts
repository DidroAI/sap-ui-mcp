/**
 * Made-up Web Dynpro pages, written by hand in the shapes Web Dynpro ABAP draws (Lightspeed `ct`/`lsdata`
 * controls, FESR's hidden application field). Names and numbers are invented: ZTEST_ORDER, 4711.
 */

/** A minimal Web Dynpro screen: the hidden fields, a page header with its title, one button. */
export const WDA_MIN = `<!doctype html><html lang="en"><head><title>Display Test Order 4711</title></head><body>
<input id="fesrAppName" ct="I" lsdata='{"0":"/ZTEST/ORDER~/ZTEST/ORDER_CFG"}' type="hidden" name="fesrAppName" value="/ZTEST/ORDER~/ZTEST/ORDER_CFG">
<input id="sap-wd-secure-id" ct="I" lsdata='{"0":"0123456789ABCDEF"}' type="hidden" name="sap-wd-secure-id" value="0123456789ABCDEF">
<div id="WD01" ct="PHM" lsdata='{"1":"Display Test Order 4711"}' role="banner"><span>Display Test Order 4711</span></div>
<div id="WD02" ct="B" lsdata='{"0":"Edit","2":"STANDARD"}' role="button" tabindex="0">Edit</div>
<div id="ur-loading" ct="LA" style="display:none"></div>
</body></html>`;

/** The same screen as older releases draw it: JavaScript lsdata, no FESR field. */
export const WDA_ECC_MIN = `<!doctype html><html lang="en"><head><title>Order</title></head><body>
<input id="sap-wd-secure-id" ct="I" lsdata="{0:'0123456789ABCDEF'}" type="hidden" value="0123456789ABCDEF">
<div id="WD01" ct="PHM" lsdata="{1:'Display\\x20Test Order 4711'}"><span>Display Test Order 4711</span></div>
<div id="WD02" ct="B" lsdata="{0:'Edit'}" role="button">Edit</div>
</body></html>`;

/** WDA_MIN with a popup on top. */
export const WDA_POPUP = WDA_MIN.replace(
  "</body>",
  `<div id="WD10" ct="PW" role="dialog" style="position:absolute;top:10px;left:10px;width:200px;height:100px"><span id="WD10-header-title-txt">Search: Carrier</span></div></body>`,
);

/** SAP's logon page at a Web Dynpro address. */
export const WDA_LOGON = `<!doctype html><html><head><title>Logon</title></head><body><form name="loginForm" method="POST">
<input id="sap-user" name="sap-user"><input id="sap-password" name="sap-password" type="password"><div id="LOGON_BUTTON">Log On</div></form></body></html>`;

/** After the logon: the question whether to end the user's other logons. */
export const WDA_LOGON_QUERY = `<!doctype html><html><head><title>Logon Status Check</title></head><body>
<p>You are already logged on to the system in the following sessions:</p>
<div id="SESSION_QUERY_CANCEL_BUTTON" ct="B" lsdata='{"0":"Cancel all existing logons"}' role="button">Cancel all existing logons</div>
<div id="SESSION_QUERY_CONTINUE_BUTTON" ct="B" lsdata='{"0":"Continue","2":"EMPHASIZED"}' role="button">Continue</div></body></html>`;

// ---- Screens for the reader (SAP-61 stage 2), in the shapes S/4HANA draws, and the same as older releases draw them.

/** How a release writes a control: S/4HANA (JSON lsdata, the stable id in an attribute's name) or older (JavaScript lsdata, the stable id as the DOM id, upper case). */
type Shape = "s4" | "ecc";

/** An escaped stable id as the name of a data-cust-sid attribute ("/" and ":" as character references). */
const sidAttr = (sid: string) => `data-cust-sid${sid.replace(/\//g, "&#x2f;").replace(/:/g, "&#x3a;")}=""`;

/** lsdata in the release's notation. */
function lsdata(shape: Shape, d: Record<string, string | number | boolean>): string {
  if (shape === "s4") return `lsdata='${JSON.stringify(d).replace(/'/g, "&#39;")}'`;
  const v = (x: string | number | boolean) => (typeof x === "string" ? `'${x.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/ /g, "\\x20")}'` : String(x));
  return `lsdata="{${Object.entries(d)
    .map(([k, x]) => `${k}:${v(x)}`)
    .join(",")}}"`;
}

/** A control's opening attributes: its DOM id and stable id as the release writes them, its type and lsdata. */
function at(shape: Shape, dom: string, sid: string, ct: string, d: Record<string, string | number | boolean> = {}): string {
  const id = shape === "s4" || !sid ? dom : sid.toUpperCase();
  return `id="${id}" ct="${ct}" ${lsdata(shape, d)}${shape === "s4" && sid ? ` ${sidAttr(sid)}` : ""}`;
}
/** The DOM id a control has in this shape (labels point at it). */
const dom = (shape: Shape, d: string, sid: string) => (shape === "s4" || !sid ? d : sid.toUpperCase());

const HEAD = "fpm_ovp_component./ztest/order:page_header";
const FORM = "fpm_form_uibb_gl2./ztest/order.fpm_form_uibb_gl2_/ztest/wdcc_order_00_:v_form";
const FOOT = "fpm_ovp_component./ztest/order:page_footer";

/** An object page (FPM OVP): header toolbar with a hotkey and a menu, tabs, a form, a dropdown, a checkbox, the footer. */
export function wdaOvp(shape: Shape): string {
  const a = (d: string, sid: string, ct: string, l: Record<string, string | number | boolean> = {}) => at(shape, d, sid, ct, l);
  const id = (d: string, sid: string) => dom(shape, d, sid);
  const carrier = `${FORM}.fgl2_5e7a0c3d9b2f4e61a08c7d4220ac4711`;
  const weight = `${FORM}.fgl2_5e7a0c3d9b2f4e61a08c7d4220aa4711`;
  return `<!doctype html><html lang="en"><head><title>Order</title></head><body>
<input id="fesrAppName" ct="I" type="hidden" value="/ZTEST/ORDER~/ZTEST/ORDER">
<input id="sap-wd-secure-id" ct="I" type="hidden" value="0123456789ABCDEF">
<div id="WD01" ct="PHM" ${lsdata(shape, { 1: "Display Test Order 4711" })} role="banner">Display Test Order 4711</div>
<div id="WD02" ct="T" role="toolbar">
  <div ${a("WD03", `${HEAD}.fpm_ca_toolbar_element_id_2`, "B", { 0: "Edit", 17: "E", 18: "CTRL_E" })} role="button" tabindex="0">Edit</div>
  <div ${a("WD04", `${HEAD}.fpm_ca_toolbar_element_id_36`, "B", { 0: "Copy", 4: "Copy Once" })} role="button">Copy</div>
  <div ${a("WD05", `${HEAD}.fpm_ca_toolbar_element_id_23`, "B", { 0: "Check", 13: true, 14: "WD40" })} role="button">Check</div>
  <div ${a("WD06", `${HEAD}.fpm_ca_toolbar_element_id_3`, "B", { 0: "Cancel Document", 5: false })} role="button" aria-disabled="true">Cancel Document</div>
  <div ${a("WD07", `${HEAD}.fpm_ca_header_toolbar_standard_function_help`, "B", { 0: "Help", 4: "Help", 13: true })} role="button" style="width:20px;height:20px"><span class="icon"></span></div>
  <span ct="TBARSEP" id="WD08" lsdata="{}"></span>
</div>
<div id="WD09" ct="HKC" style="display:none"><span ct="HK" id="WD0A" ${lsdata(shape, { 0: "CTRL_C", 1: id("WD04", `${HEAD}.fpm_ca_toolbar_element_id_36`) })}></span></div>
<div id="WD40" ct="POMN" role="menu" style="display:none"><div ct="POMNI" id="WD41" ${lsdata(shape, { 0: "Consistency" })} role="menuitem">Consistency</div></div>
<div ${a("WD10", "fpm_ovp_component./ztest/order:page_content.panel_stack_1_col_1_row_1", "PST", { 11: "General Data" })} role="presentation">
  <div role="tablist">
    <div role="tab" data-sap-ls-panel-title="General Data" aria-selected="true">General Data</div>
    <div role="tab" data-sap-ls-panel-title="Items" aria-selected="false">Items</div>
    <div role="tab" data-sap-ls-panel-title="Notes" aria-selected="false">Notes</div>
  </div>
  <div ${a("WD11", "fpm_ovp_component./ztest/order:page_content.panel_cfg_uibb_1", "P", { 8: "General Data" })}>
    <h3 ${a("WD12", `${FORM}.fgl2_0f59f55f5c26ce2fe10000000a000042`, "SH", { 0: "Header" })} role="heading">Header</h3>
    <label ${a("WD13", `${FORM}.fgl2_7c3d2f110a1b2c3de10000000a000042_label`, "L", { 1: id("WD14", `${FORM}.fgl2_7c3d2f110a1b2c3de10000000a000042`), 3: "Means of Transport" })} for="${id("WD14", `${FORM}.fgl2_7c3d2f110a1b2c3de10000000a000042`)}">Means of Transport</label>
    <span class="lsField lsField--readonly"><input ${a("WD14", `${FORM}.fgl2_7c3d2f110a1b2c3de10000000a000042`, "I", { 0: "TRUCK", 7: true })} type="text" readonly value="TRUCK" role="textbox"></span>
    <label ${a("WD15", `${weight}_label`, "L", { 1: id("WD16", weight), 3: "Weight" })} for="${id("WD16", weight)}">Weight</label>
    <span class="lsField lsField--readonly"><input ${a("WD16", weight, "I", { 0: "1,200", 7: true })} type="text" readonly value="1,200" role="textbox"></span>
    <span class="lsField lsField--readonly"><input ${a("WD17", `${FORM}.fgl2_5e7a0c3d9b2f4e61a08c7d4220ab4711`, "I", { 0: "KG", 7: true })} type="text" readonly value="KG" title="Weight Unit" role="textbox"></span>
    <span class="lsField lsField--readonly"><input ${a("WD18", `${FORM}.fgl2_5e7a0c3d9b2f4e61a19b6c5d0e8f2a17`, "I", { 7: true })} type="text" readonly value="" role="textbox"></span>
    <label ${a("WD19", `${carrier}_label`, "L", { 1: id("WD1A", `${carrier}.1`), 3: "Carrier", 4: true })} for="${id("WD1A", `${carrier}.1`)}" aria-label="Carrier Required">Carrier</label>
    <table class="lsField lsField--f4 lsField--hashelp"><tbody><tr><td><input ${a("WD1A", `${carrier}.1`, "CBS", { 1: "FREETEXT", 7: true })} type="text" value="" role="textbox"></td><td><span id="WD1A-btn" class="lsField__help"></span></td></tr></tbody></table>
    <label ${a("WD1B", `${FORM}.fgl2_8d3d2f110a1b2c3de10000000a000042_label`, "L", { 1: id("WD1C", `${FORM}.fgl2_8d3d2f110a1b2c3de10000000a000042`), 3: "Origin" })} for="${id("WD1C", `${FORM}.fgl2_8d3d2f110a1b2c3de10000000a000042`)}">Origin</label>
    <span ${a("WD1C", `${FORM}.fgl2_8d3d2f110a1b2c3de10000000a000042`, "TV", { 0: "Manual Creation", 1: "Origin" })}>Manual Creation</span>
    <label ${a("WD1D", `${FORM}.ddlb_priority_label`, "L", { 1: id("WD1E", `${FORM}.ddlb_priority`), 3: "Priority" })} for="${id("WD1E", `${FORM}.ddlb_priority`)}">Priority</label>
    <span class="lsField"><input ${a("WD1E", `${FORM}.ddlb_priority`, "CB", { 3: "WD1F", 5: "Normal" })} type="text" readonly aria-readonly="false" value="Normal" role="combobox"></span>
    <div ct="LIB_P" id="WD1F" role="listbox" style="display:none"><div ct="LIB_I" id="WD20" data-itemkey="1" data-itemvalue1="High" role="option">High</div><div ct="LIB_I" id="WD21" data-itemkey="2" data-itemvalue1="Normal" role="option">Normal</div><div ct="LIB_I" id="WD22" data-itemkey="3" data-itemvalue1="Low" role="option">Low</div></div>
    <label ${a("WD23", `${FORM}.chk_hazard_label`, "L", { 1: id("WD24", `${FORM}.chk_hazard`), 3: "Dangerous Goods" })} for="${id("WD24", `${FORM}.chk_hazard`)}">Dangerous Goods</label>
    <span ${a("WD24", `${FORM}.chk_hazard`, "C_standards", { 3: true })} role="checkbox" aria-checked="true" aria-readonly="true" style="display:inline-block;width:16px;height:16px"></span>
  </div>
  <div ${a("WD30", "fpm_ovp_component./ztest/order:page_content.panel_cfg_uibb_2", "P", { 8: "Items" })} style="display:none">
    <div ${a("WD31", "fpm_list_uibb./ztest/order.items:v_list.btn_hidden", "B", { 0: "Hidden Button" })} role="button">Hidden Button</div>
  </div>
</div>
<div id="WD50" ct="T" role="toolbar">
  <div ${a("WD51", `${FOOT}.fpm_ca_footer_toolbar_main_element_id_1`, "B", { 0: "Save", 2: "EMPHASIZED", 5: false })} role="button" aria-disabled="true">Save</div>
  <div ${a("WD52", `${FOOT}.fpm_ca_footer_toolbar_main_element_id_35`, "B", { 0: "Cancel" })} role="button">Cancel</div>
</div>
<div id="ur-loading" ct="LA" style="display:none"></div>
</body></html>`;
}

/** What the reader reads of wdaOvp, in either shape. */
export const WDA_OVP_VIEW = [
  "WEBDYNPRO /ZTEST/ORDER  SYSTEM ZTS (100)",
  'WINDOW main  "Display Test Order 4711"',
  "fpm_ca_toolbar_element_id_2  button  Edit  (Ctrl+E)",
  "fpm_ca_toolbar_element_id_36  button  Copy  (Ctrl+C)",
  "fpm_ca_toolbar_element_id_23  button  Check  (menu)",
  "fpm_ca_toolbar_element_id_3  button  Cancel Document  (greyed out)",
  "fpm_ca_header_toolbar_standard_function_help  button  Help  (menu)",
  "panel_stack_1_col_1_row_1  tabs  [General Data] | Items | Notes",
  "SECTION Header",
  'fgl2_7c3d2f11  field  Means of Transport = "TRUCK"  (read-only)',
  'fgl2_20aa4711  field  Weight = "1,200"  (read-only)',
  'fgl2_20ab4711  field  Weight Unit = "KG"  (read-only)',
  'fgl2_0e8f2a17  field  Weight (2) = ""  (read-only)',
  'fgl2_20ac4711.1  field  Carrier = ""  (edit, required, f4)',
  'fgl2_8d3d2f11  field  Origin = "Manual Creation"  (read-only)',
  'ddlb_priority  dropdown  Priority = "Normal"  (edit)  3 options: High, Normal, Low',
  "chk_hazard  checkbox  [x] Dangerous Goods  (read-only)",
  "fpm_ca_footer_toolbar_main_element_id_1  button  Save  (emphasized, greyed out)",
  "fpm_ca_footer_toolbar_main_element_id_35  button  Cancel",
];

const TREE = "fpm_tree_uibb./ztest/order.fpm_tree_uibb_/ztest/wdcc_items_00_:v_tree";

/** A tree of items (FPM tree UIBB): a fixed half (selection, hierarchy) and a scrolling half that share row numbers; two levels. */
export const WDA_TREE = `<!doctype html><html lang="en"><head><title>Items</title></head><body>
<input id="fesrAppName" ct="I" type="hidden" value="/ZTEST/ORDER~/ZTEST/ORDER">
<div id="WD01" ct="PHM" lsdata='{"1":"Display Test Order 4711"}'>Display Test Order 4711</div>
<table id="WD60" ct="STCS" lsdata='{"10":"MULTI"}' ${sidAttr(`${TREE}.dynamic_table`)} crc="3" vcrc="5" fvcri="0" mtxhrc="1">
 <tbody><tr><td><div id="WD61" ct="HAR" lsdata='{"1":"All Items","2":"All Items"}'>All Items</div></td></tr>
 <tr><td><table><tbody>
  <tr><th lsmatrixrowindex="0" lsmatrixcolindex="0" subct="HC" lsdata='{"2":"SELECTIONCOLUMN"}'><span class="lsSapTable--pseudoHidden">To select all, press the spacebar.</span></th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="1" subct="HC" lsdata='{"7":"Item Hierarchy"}' t="Item Hierarchy"><span ct="CP" id="WD62" lsdata='{"0":"Item Hierarchy","1":"Item Hierarchy"}'>Item Hierarchy</span></th></tr>
  <tr><td lsmatrixrowindex="1" lsmatrixcolindex="0" subct="SC"><div class="urSTSCOuterDiv urSTRowUnSelIcon"><span class="lsSapTable--pseudoHidden">To select a row, press the spacebar.</span></div></td>
      <td lsmatrixrowindex="1" lsmatrixcolindex="1" subct="HIC" lv="0" lsdata='{"5":"EXPANDED"}'><span class="lsSTStatusImg" title="Collapse Node"></span><span id="WD63-arialabel" style="display:none">Level 0 Expanded</span><a id="WD63" ct="LN" lsdata='{"1":"Vehicle 0001"}' role="link">Vehicle 0001</a></td></tr>
  <tr><td lsmatrixrowindex="2" lsmatrixcolindex="0" subct="SC"><div class="urSTSCOuterDiv urSTRowSelIcon"></div></td>
      <td lsmatrixrowindex="2" lsmatrixcolindex="1" subct="HIC" lv="1" lsdata='{"4":1,"5":"COLLAPSED"}'><a id="WD64" ct="LN" lsdata='{"1":"Freight Unit 4711"}' role="link">Freight Unit 4711</a></td></tr>
  <tr><td lsmatrixrowindex="3" lsmatrixcolindex="0" subct="SC"><div class="urSTSCOuterDiv urSTRowUnSelIcon"></div></td>
      <td lsmatrixrowindex="3" lsmatrixcolindex="1" subct="HIC" lv="1" lsdata='{"4":1,"5":"LEAF"}'><span id="WD65" ct="TV" lsdata='{"0":"Product 10"}'>Product 10</span></td></tr>
 </tbody></table></td>
 <td><table><tbody>
  <tr><th lsmatrixrowindex="0" lsmatrixcolindex="2" subct="HC" lsdata='{}'><span ct="CP" id="WD66" lsdata='{"1":"Gross\\nWeight"}'>Gross Weight</span></th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="3" subct="HC" lsdata='{"7":"Unit"}'>Unit</th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="4" subct="HC" lsdata='{"7":"Package ID"}'>Package ID</th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="5" subct="HC" lsdata='{"7":"Hazardous"}'>Hazardous</th></tr>
  <tr><td lsmatrixrowindex="1" lsmatrixcolindex="2" subct="STC"><span id="WD67" ct="I" lsdata='{"0":"3,672","7":true}' role="textbox" aria-readonly="true">3,672</span></td>
      <td lsmatrixrowindex="1" lsmatrixcolindex="3" subct="STC"><span id="WD68" ct="I" lsdata='{"0":"KG","7":true}' role="textbox" aria-readonly="true">KG</span></td>
      <td lsmatrixrowindex="1" lsmatrixcolindex="4" subct="STC"><div class="lsSTEmptyRow" role="text" aria-label="Empty">&nbsp;</div></td>
      <td lsmatrixrowindex="1" lsmatrixcolindex="5" subct="STC"><span id="WD69" ct="C_standards" role="checkbox" aria-checked="false"></span></td></tr>
  <tr><td lsmatrixrowindex="2" lsmatrixcolindex="2" subct="STC"><span id="WD6A" ct="I" lsdata='{"0":"1,890","7":true}' role="textbox">1,890</span></td>
      <td lsmatrixrowindex="2" lsmatrixcolindex="3" subct="STC"><span id="WD6B" ct="CB" lsdata='{"5":"KG"}' role="textbox">KG</span></td>
      <td lsmatrixrowindex="2" lsmatrixcolindex="4" subct="STC"><div class="lsSTEmptyRow" role="text" aria-label="Empty">&nbsp;</div></td>
      <td lsmatrixrowindex="2" lsmatrixcolindex="5" subct="STC"><span id="WD6C" ct="C_standards" role="checkbox" aria-checked="true"></span></td></tr>
  <tr><td lsmatrixrowindex="3" lsmatrixcolindex="2" subct="STC"><span id="WD6D" ct="I" lsdata='{"0":"1,890","7":true}' role="textbox">1,890</span></td>
      <td lsmatrixrowindex="3" lsmatrixcolindex="3" subct="STC"><span id="WD6E" ct="I" lsdata='{"0":"KG","7":true}' role="textbox">KG</span></td>
      <td lsmatrixrowindex="3" lsmatrixcolindex="4" subct="STC"><div class="lsSTEmptyRow" role="text" aria-label="Empty">&nbsp;</div></td>
      <td lsmatrixrowindex="3" lsmatrixcolindex="5" subct="STC"><span id="WD6F" ct="C_standards" role="checkbox" aria-checked="false"></span></td></tr>
 </tbody></table></td></tr></tbody></table>
<div ${sidAttr(`${TREE}.fpm_expand_all`)} id="WD70" ct="B" lsdata='{"0":"Expand All"}' role="button">Expand All</div>
</body></html>`;

/** A question of Web Dynpro's own on top of a form: its buttons have no stable ids. */
export const WDA_CONFIRM = `<!doctype html><html lang="en"><head><title>Order</title></head><body>
<input id="fesrAppName" ct="I" type="hidden" value="/ZTEST/ORDER~/ZTEST/ORDER">
<div id="WD01" ct="PHM" lsdata='{"1":"Change Test Order 4711"}'>Change Test Order 4711</div>
<div ${sidAttr("ztest_order.main:v_main.btn_save")} id="WD02" ct="B" lsdata='{"0":"Save","2":"EMPHASIZED"}' role="button">Save</div>
<label id="WD03" ct="L" lsdata='{"1":"WD04","3":"Description"}' for="WD04">Description</label>
<input ${sidAttr("ztest_order.main:v_main.inp_descr")} id="WD04" ct="I" lsdata='{}' type="text" value="Rush order" role="textbox">
<label id="WD05" ct="L" lsdata='{"1":"WD06","3":"Reference"}' for="WD06">Reference</label>
<input ${sidAttr("ztest_order.main:v_main.inp_ref")} id="WD06" ct="I" lsdata='{}' type="text" value="" role="textbox">
<div id="WDWL1" ct="PW_standards" role="dialog" aria-labelledby="WDWL1-header-title-txt" style="position:absolute;top:40px;left:40px;width:300px;height:150px;background:#fff">
  <span id="WDWL1-header-title-txt">Save Changes</span>
  <span ${sidAttr("wdr_popup_to_confirm.wdr_popup_to_confirm:v_popup.text_view")} id="WD10" ct="TV" lsdata='{"0":"Do you want to save your changes?"}'>Do you want to save your changes?</span>
  <div id="WD11" ct="B" lsdata='{"0":"Yes","2":"ACCEPT"}' role="button">Yes</div>
  <div id="WD12" ct="B" lsdata='{"0":"No","2":"REJECT"}' role="button">No</div>
  <div id="WD13" ct="B" lsdata='{"0":"Cancel"}' role="button">Cancel</div>
</div>
</body></html>`;

const VH = "wdr_f4_elementary.wdr_f4_elementary_/ztest/sh_carrier:v_select_options";

/** A value help (search help in a popup): token search fields, Go, a result table, Cancel without a stable id. */
export const WDA_VH = `<!doctype html><html lang="en"><head><title>Order</title></head><body>
<input id="fesrAppName" ct="I" type="hidden" value="/ZTEST/ORDER~/ZTEST/ORDER">
<div id="WD01" ct="PHM" lsdata='{"1":"Display Test Order"}'>Display Test Order</div>
<label id="WD02" ct="L" lsdata='{"1":"WD03","3":"Order"}' for="WD03">Order</label>
<input ${sidAttr("ztest_order.main:v_init.inp_order.1")} id="WD03" ct="CBS" lsdata='{}' type="text" value="" role="textbox">
<div id="WDWL1" ct="PW_standards" role="dialog" style="position:absolute;top:20px;left:20px;width:600px;height:400px;background:#fff">
  <span id="WDWL1-header-title-txt">Search: Carrier</span>
  <div ${sidAttr(`${VH}.fiori_go`)} id="WD20" ct="B" lsdata='{"0":"Go","2":"EMPHASIZED"}' role="button">Go</div>
  <label ${sidAttr(`${VH}.tk_lbl_attr_1`)} id="WD21" ct="L" lsdata='{"1":"WD22","3":"Carrier"}'>Carrier</label>
  <span ${sidAttr(`${VH}.tk_attr_1`)} id="WD22" ct="TOKENIZER" lsdata='{"7":"F4LOOKUP"}'><span class="lsControl--pseudoHidden">May contain items</span><input id="WD22-input" ct="CBS" lsdata='{}' type="text" value="ZT*" role="textbox"></span>
  <label ${sidAttr(`${VH}.tk_lbl_attr_2`)} id="WD23" ct="L" lsdata='{"1":"WD24","3":"City"}'>City</label>
  <span ${sidAttr(`${VH}.tk_attr_2`)} id="WD24" ct="TOKENIZER" lsdata='{"7":"F4LOOKUP"}'><input id="WD24-input" ct="CBS" lsdata='{}' type="text" value="" role="textbox"></span>
  <table id="WD30" ct="STCS" lsdata='{}' ${sidAttr("wdr_f4_elementary.wdr_f4_elementary_/ztest/sh_carrier:v_value_list.c_table")} crc="3" vcrc="7" fvcri="0" mtxhrc="1"><tbody>
    <tr><td><div id="WD31" ct="HAR" lsdata='{"1":"Items (3)"}'>Items (3)</div></td></tr>
    <tr><th lsmatrixrowindex="0" lsmatrixcolindex="0" subct="HC" lsdata='{"7":"Carrier"}'>Carrier</th><th lsmatrixrowindex="0" lsmatrixcolindex="1" subct="HC" lsdata='{"7":"Name"}'>Name</th></tr>
    <tr><td lsmatrixrowindex="1" lsmatrixcolindex="0" subct="STC"><span id="WD32" ct="TV" lsdata='{"0":"ZT01"}'>ZT01</span></td><td lsmatrixrowindex="1" lsmatrixcolindex="1" subct="STC"><span id="WD33" ct="TV" lsdata='{"0":"Test Carrier One"}'>Test Carrier One</span></td></tr>
    <tr><td lsmatrixrowindex="2" lsmatrixcolindex="0" subct="STC"><span id="WD34" ct="TV" lsdata='{"0":"ZT02"}'>ZT02</span></td><td lsmatrixrowindex="2" lsmatrixcolindex="1" subct="STC"><span id="WD35" ct="TV" lsdata='{"0":"Test Carrier Two"}'>Test Carrier Two</span></td></tr>
    <tr><td lsmatrixrowindex="3" lsmatrixcolindex="0" subct="STC"><span id="WD36" ct="TV" lsdata='{"0":"ZT03"}'>ZT03</span></td><td lsmatrixrowindex="3" lsmatrixcolindex="1" subct="STC"><span id="WD37" ct="TV" lsdata='{"0":"Test Carrier Three"}'>Test Carrier Three</span></td></tr>
    <tr><td lsmatrixrowindex="4" lsmatrixcolindex="0" subct="STC"><div class="lsSTEmptyRow">&nbsp;</div></td><td lsmatrixrowindex="4" lsmatrixcolindex="1" subct="STC"><div class="lsSTEmptyRow">&nbsp;</div></td></tr>
  </tbody></table>
  <div id="WD40" ct="B" lsdata='{"0":"Cancel"}' role="button">Cancel</div>
</div>
</body></html>`;

/** A wizard (FPM GAF): its roadmap at step 2, Previous and Next, and the message area with an error and a warning. */
export const WDA_GAF = `<!doctype html><html lang="en"><head><title>Create</title></head><body>
<input id="fesrAppName" ct="I" type="hidden" value="ZTEST_WIZARD~ZTEST_WIZARD_CFG">
<div id="WD01" ct="PHM" lsdata='{"1":"Create Test Booking: Step 2 (Details)"}'>Create Test Booking</div>
<div id="WD02" ct="MA" lsdata='{"3":"Current Messages"}'>
  <div id="WD03" ct="MSG" lsdata='{"0":"ERROR","1":"Enter a carrier"}' role="listitem">Error Enter a carrier</div>
  <div id="WD04" ct="MSG" lsdata='{"0":"WARNING","1":"The date is in the past"}' role="listitem">Warning The date is in the past</div>
</div>
<table ${sidAttr("fpm_gaf_component.ztest_wizard:cnr_view.roadmap")} id="WD10" ct="RM" lsdata='{}'><tbody><tr>
  <td><div ct="RMI" id="WD11" lsdata='{"1":"","3":"1 ","4":"Select"}' role="listitem">1 Select</div></td>
  <td><div ct="RMI" id="WD12" lsdata='{"1":"SELECTED","3":"2 ","4":"Details"}' role="listitem" aria-current="step">2 Details</div></td>
  <td><div ct="RMI" id="WD13" lsdata='{"1":"","3":"3 ","4":"Review"}' role="listitem">3 Review</div></td>
</tr></tbody></table>
<div ${sidAttr("fpm_gaf_component.ztest_wizard:cnr_view.previous_step_cp")} id="WD20" ct="B" lsdata='{"0":"Previous","2":"PREVIOUS"}' role="button">Previous</div>
<div ${sidAttr("fpm_gaf_component.ztest_wizard:cnr_view.next_step_cp")} id="WD21" ct="B" lsdata='{"0":"Next","2":"NEXT"}' role="button">Next</div>
</body></html>`;

// ---- Screens for the actions (SAP-61 stage 3), with a tiny fake of Lightspeed.

/**
 * A fake of Lightspeed, enough to act on: every click, change and F4 is written to `window.__events` (with the DOM
 * id and stable id of the element), and each sends a POST to /wd-post (answered after a delay) while #ur-loading
 * shows, as a round trip does. Dropdown lists and button menus open on a click, checkboxes and tabs change, a tree
 * node opens or closes, and a table marked data-fake-scroll shows `vcrc` of its rows and scrolls a row per wheel turn.
 */
export const FAKE_LS = `<script>
window.__events = []; window.__posts = 0; window.__answered = 0;
const sidOf = (e) => { for (const a of e.getAttributeNames()) if (a.startsWith("data-cust-sid")) { const t = document.createElement("textarea"); t.innerHTML = a.slice(13); return t.value.toLowerCase(); } return ""; };
const ls = (e) => { try { return JSON.parse(e.getAttribute("lsdata") || "{}"); } catch { return {}; } };
const roundTrip = () => {
  const l = document.getElementById("ur-loading");
  if (l) l.style.display = "block";
  window.__posts++;
  fetch("/wd-post", { method: "POST", body: "event" }).then(() => { window.__answered++; if (l) l.style.display = "none"; });
};
const who = (e) => { const c = e.closest("[id$='-sec'], [ct], [role=tab], [role=option], td[lsmatrixrowindex]") || e; return { dom: c.id, sid: sidOf(c), text: (c.getAttribute("data-sap-ls-panel-title") || c.textContent || "").trim().slice(0, 30), row: e.closest("td[lsmatrixrowindex]")?.getAttribute("lsmatrixrowindex") ?? null }; };
document.addEventListener("click", (ev) => {
  const e = ev.target;
  window.__events.push({ type: "click", ...who(e) });
  const cb = e.closest("[ct=CB]");
  if (cb) { const box = document.getElementById(ls(cb)["3"]); if (box) box.style.display = "block"; return; }
  const item = e.closest("[ct=LIB_I]");
  if (item) { const box = item.closest("[ct=LIB_P]"); const input = document.querySelector('[ct=CB][lsdata*="' + box.id + '"]'); input.value = item.getAttribute("data-itemvalue1"); box.style.display = "none"; roundTrip(); return; }
  const sec = e.closest("[id$='-sec']");
  if (sec) { const m = document.getElementById(ls(document.getElementById(sec.id.slice(0, -4)))["14"]); if (m) { m.style.display = "block"; return; } }
  const btn = e.closest("[ct=B]");
  if (btn && ls(btn)["13"] && !ls(btn)["15"]) { const m = document.getElementById(ls(btn)["14"]); if (m) { m.style.display = "block"; return; } }
  const mi = e.closest("[ct=POMNI]");
  if (mi) mi.closest("[ct=POMN]").style.display = "none";
  const box = e.closest("[role=checkbox]");
  if (box) box.setAttribute("aria-checked", box.getAttribute("aria-checked") === "true" ? "false" : "true");
  const tab = e.closest("[role=tab]");
  if (tab) for (const t of tab.parentElement.querySelectorAll("[role=tab]")) t.setAttribute("aria-selected", String(t === tab));
  const hic = e.closest("td[subct=HIC]");
  if (hic && e.matches(".lsSTStatusImg")) { const d = ls(hic); d["5"] = d["5"] === "EXPANDED" ? "COLLAPSED" : "EXPANDED"; hic.setAttribute("lsdata", JSON.stringify(d)); }
  const sc = e.closest("td[subct=SC]");
  if (sc) for (const o of sc.querySelectorAll(".urSTSCOuterDiv")) o.className = "urSTSCOuterDiv urSTRowSelIcon";
  roundTrip();
}, true);
document.addEventListener("change", (ev) => { window.__events.push({ type: "change", ...who(ev.target), value: ev.target.value }); roundTrip(); }, true);
document.addEventListener("keydown", (ev) => { if (ev.ctrlKey && ev.key.length === 1) { window.__events.push({ type: "hotkey", key: "Ctrl+" + ev.key.toUpperCase() }); roundTrip(); return; } if (ev.key === "F4" || ev.key === "Enter") { window.__events.push({ type: ev.key, ...who(document.activeElement || document.body) }); roundTrip(); } }, true);
const drawRows = (t) => { const first = Number(t.dataset.first || 0); const n = Number(t.getAttribute("vcrc")); for (const tr of t.querySelectorAll("tr[data-row]")) tr.style.display = Number(tr.dataset.row) >= first && Number(tr.dataset.row) < first + n ? "" : "none"; };
for (const t of document.querySelectorAll("[data-fake-scroll]")) {
  drawRows(t);
  t.addEventListener("wheel", (ev) => { ev.preventDefault(); const max = Number(t.getAttribute("crc")) - Number(t.getAttribute("vcrc")); t.dataset.first = String(Math.max(0, Math.min(max, Number(t.dataset.first || 0) + Math.sign(ev.deltaY)))); drawRows(t); }, { passive: false });
}
</script>`;

const LIST = "fpm_list_uibb./ztest/order.fpm_list_uibb_/ztest/wdcc_stops_00_:v_list";

/** A list of 30 stops that shows 5 at a time (all 30 in the page, as Web Dynpro holds a fragment), scrolled with the wheel. */
function stopsTable(): string {
  const rows = Array.from(
    { length: 30 },
    (_, i) =>
      `<tr data-row="${i}"><td lsmatrixrowindex="${i + 1}" lsmatrixcolindex="0" subct="SC"><div class="urSTSCOuterDiv urSTRowUnSelIcon" role="gridcell" style="display:inline-block;width:20px;height:18px"></div></td><td lsmatrixrowindex="${i + 1}" lsmatrixcolindex="1" subct="STC"><span id="WDS${i}" ct="TV" lsdata='{"0":"Stop ${i}"}'>Stop ${i}</span></td></tr>`,
  ).join("");
  return `<table id="WD90" ct="STCS" lsdata='{}' ${sidAttr(`${LIST}.stops`)} crc="30" vcrc="5" fvcri="0" mtxhrc="1" data-fake-scroll><tbody>
<tr><td><div id="WD91" ct="HAR" lsdata='{"1":"Stops"}'>Stops</div></td></tr>
<tr><th lsmatrixrowindex="0" lsmatrixcolindex="0" subct="HC" lsdata='{"2":"SELECTIONCOLUMN"}'></th><th lsmatrixrowindex="0" lsmatrixcolindex="1" subct="HC" lsdata='{"7":"Stop"}'>Stop</th></tr>
${rows}</tbody></table>`;
}

/**
 * The object page (wdaOvp, S/4HANA shape) with more to act on: a checkbox that can change, a greyed button, a link,
 * two buttons whose stable ids end the same, the tree of WDA_TREE, a list of 30 stops, and the fake Lightspeed.
 */
export function wdaActPage(): string {
  const tree = WDA_TREE.slice(WDA_TREE.indexOf('<table id="WD60"'), WDA_TREE.indexOf("<div ", WDA_TREE.indexOf("</tbody></table></td></tr></tbody></table>")))
    // An expander on the closed node too.
    .replace(`lsdata='{"4":1,"5":"COLLAPSED"}'>`, `lsdata='{"4":1,"5":"COLLAPSED"}'><span class="lsSTStatusImg" title="Expand Node" style="display:inline-block;width:12px;height:12px"></span>`)
    .replace(`<span class="lsSTStatusImg" title="Collapse Node"></span>`, `<span class="lsSTStatusImg" title="Collapse Node" style="display:inline-block;width:12px;height:12px"></span>`);
  const more = `
<label id="WD81" ct="L" lsdata='{"1":"WD80","3":"Urgent"}' for="WD80">Urgent</label>
<span ${sidAttr(`${FORM}.chk_urgent`)} id="WD80" ct="C_standards" role="checkbox" aria-checked="false" style="display:inline-block;width:16px;height:16px"></span>
<div ${sidAttr(`${HEAD}.btn_print`)} id="WD82" ct="B" lsdata='{"0":"Print","5":false}' role="button" aria-disabled="true">Print</div>
<a ${sidAttr(`${FORM}.lnk_carrier`)} id="WD83" ct="LN" lsdata='{"1":"Carrier Details"}' role="link" href="#">Carrier Details</a>
<div ${sidAttr("ztest_order.a:v_one.btn_same")} id="WD84" ct="B" lsdata='{"0":"One"}' role="button">One</div>
<div ${sidAttr("ztest_order.b:v_two.btn_same")} id="WD85" ct="B" lsdata='{"0":"Two"}' role="button">Two</div>
${tree}
${stopsTable()}`;
  return wdaOvp("s4")
    .replace('<div id="WD40" ct="POMN" role="menu" style="display:none">', '<div id="WD40" ct="POMN" role="menu" style="display:none;position:absolute;top:0;right:0;background:#fff">')
    // A greyed-out entry, as TM's Check > Document in display: aria-disabled, lsdata 5 false.
    .replace('role="menuitem">Consistency</div>', 'role="menuitem">Consistency</div><div ct="POMNI" id="WD42" lsdata=\'{"1":"Capacity","5":false}\' role="menuitem" aria-disabled="true" class="urMnuRowDsblOn">Capacity</div>')
    .replace("</body>", `${more}\n${FAKE_LS}\n</body>`);
}

const KEYS_TABLE = "fpm_list_uibb./ztest/order.fpm_list_uibb_/ztest/wdcc_tasks_00_:v_list";

/**
 * Keys and split buttons (S/4HANA shape, the fake Lightspeed): a tab strip holding a split button "Follow Up" (its
 * main part WD72 has its own action; its menu opens on WD72-sec, as Lightspeed draws it), and a list whose row has a
 * button in a cell (not read: a control in a cell is read with its row) and a cell text that takes the focus.
 */
export function wdaKeysPage(): string {
  return `<!doctype html><html lang="en"><head><title>Display Test Order 4711</title></head><body>
<div id="WD70" ct="PST" ${sidAttr("fpm_ovp_component./ztest/order:page_content.panel_stack_9")} lsdata='{"11":"General Data"}' role="presentation">
  <div role="tablist"><div role="tab" data-sap-ls-panel-title="General Data" aria-selected="true">General Data</div></div>
  <div id="WD72-r" role="button" aria-roledescription="Split Button" tabindex="0" style="display:inline-flex">
    <div id="WD72" ct="B" ${sidAttr(`${HEAD}.fpm_ca_toolbar_element_id_31`)} lsdata='{"4":"Follow Up","13":true,"14":"WD73","15":true}' style="display:inline-block;width:80px;height:20px">Follow Up</div>
    <div id="WD72-sec" style="display:inline-block;width:20px;height:20px">v</div>
  </div>
</div>
<div id="WD73" ct="POMN" role="menu" style="display:none;position:absolute;top:0;right:0;background:#fff"><div ct="POMNI" id="WD74" lsdata='{"0":"Display Freight Unit"}' role="menuitem">Display Freight Unit</div></div>
<table id="WD75" ct="STCS" lsdata='{}' ${sidAttr(`${KEYS_TABLE}.tasks`)} crc="1" vcrc="5" fvcri="0" mtxhrc="1"><tbody>
<tr><th lsmatrixrowindex="0" lsmatrixcolindex="0" subct="HC" lsdata='{"7":"Task"}'>Task</th><th lsmatrixrowindex="0" lsmatrixcolindex="1" subct="HC" lsdata='{"7":"Action"}'>Action</th></tr>
<tr><td lsmatrixrowindex="1" lsmatrixcolindex="0" subct="STC"><span id="WD76" ct="TV" tabindex="0" lsdata='{"0":"Check stop"}'>Check stop</span></td><td lsmatrixrowindex="1" lsmatrixcolindex="1" subct="STC"><div id="WD77" ct="B" role="button" tabindex="0" lsdata='{"0":"Approve"}'>Approve</div></td></tr>
</tbody></table>
<div id="ur-loading" ct="LA" style="display:none"></div>
${FAKE_LS}
</body></html>`;
}

/**
 * A popover over a search (FPM's "Restrict Results", SAP-139): a quick view (ct QV, role dialog) holding a popover
 * container with its title, a box, a field, OK and Cancel; not a popup window (PW).
 */
export const WDA_POPOVER = `<!doctype html><html lang="en"><head><title>Search</title></head><body>
<input id="fesrAppName" ct="I" type="hidden" value="/ZTEST/ORDER~/ZTEST/ORDER">
<div id="WD01" ct="PHM" lsdata='{"1":"Search: Test Orders"}'>Search: Test Orders</div>
<div ${sidAttr("ztest_order.main:v_search.btn_restrict")} id="WD02" ct="B" lsdata='{"0":"Restrict Results"}' role="button">Restrict Results</div>
<div ${sidAttr("ztest_order.main:v_search.fiori_go")} id="WD03" ct="B" lsdata='{"0":"Go","2":"EMPHASIZED"}' role="button">Go</div>
<div id="WDF8" ct="QV" role="dialog" class="lsQuickView" style="position:absolute;top:40px;left:40px;width:300px;height:150px;background:#fff">
  <div id="WDFB" ct="POPOVERCONTAINER" class="lsPopoverContainer">
    <div id="WDFB-header"><div id="WDFB-header-title">Restrict Results</div></div>
    <div id="WDFB-content">
      <span ${sidAttr("ztest_order.max_hits:v_edit.chk_max_nr_hits")} id="WD10" ct="C" lsdata='{"0":"Restrict result","1":true}' role="checkbox" aria-checked="true">Restrict result</span>
      <label id="WD11" ct="L" lsdata='{"1":"WD12","3":"Limit to"}' for="WD12">Limit to</label>
      <input ${sidAttr("ztest_order.max_hits:v_edit.inp_max_nr_hits")} id="WD12" ct="I" lsdata='{}' type="text" value="100" role="textbox">
    </div>
    <div id="WDFB-footer">
      <div ${sidAttr("ztest_order.max_hits:v_edit.btn_ok")} id="WDFD" ct="B" lsdata='{"0":"OK","2":"EMPHASIZED"}' role="button">OK</div>
      <div ${sidAttr("ztest_order.max_hits:v_edit.btn_cancel")} id="WDFE" ct="B" lsdata='{"0":"Cancel"}' role="button">Cancel</div>
    </div>
  </div>
</div>
</body></html>`;

const SEARCH = "wd_select_options_20.ztest_po.fpm_search_uibb_ztest_po_search_cfg_00_.sel_opts:v_select_options";

/**
 * A search with token fields (S/4HANA shape of FPM's search, SAP-157): Purchase Order ID holds the token "*" beside its
 * empty input, Supplier holds none. The fake Lightspeed below removes tokens as Lightspeed does: Backspace in the empty
 * input selects the last token, Backspace on a token removes it (a round trip). A field with `data-stuck` keeps them.
 * With `error`, Lightspeed's error page shows over the app (`iframe#--ls-errorFrame`), as after a 500; with `behind`,
 * the frame has the window's size but lies behind the app, covering nothing. With `losesInput`, a removed token takes
 * the field's input with it (a field re-rendered badly). `tokens`: Purchase Order ID's tokens (default "*").
 */
/**
 * `coveredAfter`: once a token is removed, a frame of Lightspeed's lies over the whole app (review of #325: the typing
 * click after it then times out, a raw Playwright error). `lockedOnClick`: a click into Supplier Name sends a round trip
 * and makes the field read-only, so the typing after it times out. `noIds`: no control has a stable id (ECC, #366).
 * `lifts`: a field in focus lies at the end of the page, a placeholder (`<id>-ph`) in its place until the focus leaves
 * it (live, ECC and S/4). `single`: Purchase Order ID takes one value: its token fills it, a click on it removes it, and
 * its input comes once it is gone (live, S/4 FPM_BICS_OVP's Ledger).
 */
export function wdaTokenPage(options: { stuck?: boolean; error?: boolean; behind?: boolean; losesInput?: boolean; coveredAfter?: boolean; lockedOnClick?: boolean; tokens?: string[]; noIds?: boolean; lifts?: boolean; single?: boolean } = {}): string {
  const token = (text: string) => `<div ct="TOKEN" role="listitem" tabindex="-1" class="lsTokenizer__token">${text}</div>`;
  const inputFor = (n: number) => `<input id="WD${n}-input" ct="CBS" name="TokenizerComboBox" aria-roledescription="Tokenizer" lsdata='{"1":"FREETEXT"}' type="text" value="" role="textbox">`;
  const field = (n: number, sid: string, label: string, tokens: string[]) =>
    `<label id="WD${n}-l" ct="L" lsdata='{"1":"WD${n}","3":"${label}"}' for="WD${n}-input">${label}</label>
<span ${sidAttr(`${SEARCH}.${sid}`)} id="WD${n}" ct="TOKENIZER" role="list" lsdata='{"7":"F4LOOKUP"}'${options.stuck ? " data-stuck" : ""}${options.losesInput ? " data-loses-input" : ""} style="display:inline-block;min-width:200px">${tokens.map(token).join("")}${options.single && tokens.length ? "" : inputFor(n)}</span>`;
  const error = options.error
    ? `<iframe id="--ls-errorFrame" style="position:fixed;top:0;left:0;width:100%;height:100%;border:0;background:#fff;z-index:1000" srcdoc="<html><body><h1>500 Internal Server Error</h1><p>Invalid value in OPTION field</p></body></html>"></iframe>`
    : options.behind
      ? `<style>body{margin:0;min-height:100vh}</style><iframe id="--ls-errorFrame" style="position:fixed;top:0;left:0;width:100%;height:100%;border:0;z-index:-1"></iframe>`
      : `<iframe id="--ls-errorFrame" style="display:none"></iframe>`;
  const html = `<!doctype html><html lang="en"><head><title>Search: Test Purchase Orders</title></head><body>
<input id="fesrAppName" ct="I" type="hidden" value="ZTEST_PO~ZTEST_PO">
<div id="WD01" ct="PHM" lsdata='{"1":"Search: Test Purchase Orders"}'>Search: Test Purchase Orders</div>
${field(46, "tk_attr_10", "Purchase Order ID", options.tokens ?? ["*"])}
${field(53, "tk_attr_3", "Supplier Name", [])}
<div ${sidAttr(`${SEARCH}.fiori_go`)} id="WD60" ct="B" lsdata='{"0":"Go","2":"EMPHASIZED"}' role="button">Go</div>
<div id="ur-loading" ct="LA" style="display:none"></div>
${error}
${FAKE_LS}
<script>
${options.lockedOnClick ? `document.getElementById("WD53-input").addEventListener("click", (ev) => { if (ev.target.readOnly) return; ev.target.readOnly = true; roundTrip(); });` : ""}
${options.single ? `const drop = (t) => { const f = t.closest("[ct=TOKENIZER]"); t.remove(); f.insertAdjacentHTML("beforeend", ${JSON.stringify(inputFor(46))}); f.querySelector("input").focus(); roundTrip(); };
document.addEventListener("click", (ev) => { const t = ev.target.closest("[ct=TOKEN]"); if (t) drop(t); });
document.addEventListener("keydown", (ev) => { if (ev.key === "Backspace" && ev.target.matches("[ct=TOKEN]")) { ev.preventDefault(); ev.stopImmediatePropagation(); drop(ev.target); } }, true);` : ""}
${options.lifts ? `let moving = false;
document.addEventListener("focusin", (ev) => {
  const f = ev.target.closest("[ct=TOKENIZER]");
  if (moving || (f && document.getElementById(f.id + "-ph"))) return;
  moving = true;
  for (const ph of document.querySelectorAll("[id$='-ph']")) ph.replaceWith(document.getElementById(ph.id.slice(0, -3)));
  if (f) { const ph = document.createElement("span"); ph.id = f.id + "-ph"; ph.setAttribute("aria-owns", f.id); f.replaceWith(ph); document.body.append(f); ev.target.focus(); }
  moving = false;
});` : ""}
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Backspace") return;
  const e = ev.target;
  const field = e.closest && e.closest("[ct=TOKENIZER]");
  if (!field) return;
  if (e.matches("[ct=TOKEN]")) { ev.preventDefault(); if (field.hasAttribute("data-stuck")) return; e.remove(); if (field.hasAttribute("data-loses-input")) field.querySelector("input").remove(); else field.querySelector("input").focus(); roundTrip();${options.coveredAfter ? ` setTimeout(() => document.body.insertAdjacentHTML("beforeend", '<iframe id="id1797-frame" src="about:blank" style="position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:9999;border:0"></iframe>'), 0);` : ""} return; }
  if (e.matches("input") && !e.value) { const all = field.querySelectorAll("[ct=TOKEN]"); const last = all[all.length - 1]; if (last) { ev.preventDefault(); last.focus(); } }
}, true);
</script>
</body></html>`;
  return options.noIds ? html.replace(/ data-cust-sid[^\s=]*=""/g, "") : html;
}

const ALV = "salv_wd_table.ztest_orders.alv:view_table";

/**
 * A Web Dynpro ALV (SALV_WD_TABLE, S/4HANA shape), as a POWL or a report app draws it: its toolbar (the View dropdown,
 * Export with its menu, Open Settings), two functions of the app (Refresh, Delete), and its table of 30 orders that
 * shows 5 at a time. The stable ids of the View dropdown, Open Settings, the table and the app's functions
 * (`<usage>:view_table.salv_wd_*`, `f_<name>`) are those a live POWL inbox showed (S/4, 2026-12-16); Export's id
 * (`salv_wd_export`), its menu's three entries and the Export As dialog (component SALV_WD_EXPORT_AS_UI) are those of
 * live S/4 ALV lists (SALV_WD_UT_ALV_SIMPLE, S_EPM_WD_PO_LIST_ALV, 2026-12-20, SAP-214); the settings dialog's are not
 * from a capture. Names and values are made up. With `settings`, ALV's settings dialog is open on top (its tabs, Save,
 * OK, Cancel); with `exportAs`, the Export As dialog (file name, format, worksheet, Export, Cancel).
 */
export function wdaAlvPage(options: { settings?: boolean; exportAs?: boolean } = {}): string {
  const rows = Array.from(
    { length: 30 },
    (_, i) =>
      `<tr data-row="${i}"><td lsmatrixrowindex="${i + 1}" lsmatrixcolindex="0" subct="SC"><div class="urSTSCOuterDiv urSTRowUnSelIcon" role="gridcell" style="display:inline-block;width:20px;height:18px"></div></td>`
      + `<td lsmatrixrowindex="${i + 1}" lsmatrixcolindex="1" subct="STC"><span id="WDA${i}" ct="TV" lsdata='{"0":"${4711000 + i}"}'>${4711000 + i}</span></td>`
      + `<td lsmatrixrowindex="${i + 1}" lsmatrixcolindex="2" subct="STC"><span id="WDB${i}" ct="TV" lsdata='{"0":"Customer ${i}"}'>Customer ${i}</span></td>`
      + `<td lsmatrixrowindex="${i + 1}" lsmatrixcolindex="3" subct="STC"><span id="WDC${i}" ct="TV" lsdata='{"0":"${i % 2 ? "Open" : "Done"}"}'>${i % 2 ? "Open" : "Done"}</span></td></tr>`,
  ).join("");
  const settings = options.settings
    ? `<div id="WDS1" ct="PW_standards" role="dialog" aria-labelledby="WDS1-header-title-txt" style="position:absolute;top:20px;left:20px;width:600px;height:300px;background:#fff">
  <span id="WDS1-header-title-txt">Settings</span>
  <label id="WDS2" ct="L" lsdata='{"1":"WDS3","3":"View"}' for="WDS3">View</label>
  <span class="lsField"><input ${sidAttr("salv_wd_table.ztest_orders.alv:view_settings.view_name")} id="WDS3" ct="I" lsdata='{}' type="text" value="My Orders" role="textbox"></span>
  <div id="WDS4" ct="PST" ${sidAttr("salv_wd_table.ztest_orders.alv:view_settings.tabstrip")} lsdata='{"11":"Column Selection"}' role="presentation">
    <div role="tablist">
      <div role="tab" data-sap-ls-panel-title="Column Selection" aria-selected="true">Column Selection</div>
      <div role="tab" data-sap-ls-panel-title="Sort" aria-selected="false">Sort</div>
      <div role="tab" data-sap-ls-panel-title="Filter" aria-selected="false">Filter</div>
      <div role="tab" data-sap-ls-panel-title="Display" aria-selected="false">Display</div>
    </div>
  </div>
  <div ${sidAttr("salv_wd_table.ztest_orders.alv:view_settings.btn_save")} id="WDS5" ct="B" lsdata='{"0":"Save"}' role="button">Save</div>
  <div id="WDS6" ct="B" lsdata='{"0":"OK","2":"EMPHASIZED"}' role="button">OK</div>
  <div id="WDS7" ct="B" lsdata='{"0":"Cancel"}' role="button">Cancel</div>
</div>`
    : "";
  const X = "salv_wd_export_as_ui.ztest_orders.alv.salv_wd_usage_export_as";
  const exportAs = options.exportAs
    ? `<div id="WDX1" ct="PW_standards" role="dialog" aria-labelledby="WDX1-header-title-txt" style="position:absolute;top:20px;left:20px;width:600px;height:300px;background:#fff">
  <span id="WDX1-header-title-txt">Export As</span>
  <div id="WDX2" ct="SH" ${sidAttr(`${X}:view_export_as.header_file`)} lsdata='{"0":"File Settings"}'>File Settings</div>
  <label id="WDX3" ct="L" lsdata='{"1":"WDX4","3":"File Name"}' for="WDX4">File Name</label>
  <span class="lsField"><input ${sidAttr(`${X}:view_file_settings.filename.1`)} id="WDX4" ct="I" lsdata='{}' type="text" value="export_20261220_093804" role="textbox"></span>
  <label id="WDX5" ct="L" lsdata='{"1":"WDX6","3":"Format"}' for="WDX6">Format</label>
  <span class="lsField"><input ${sidAttr(`${X}:view_file_settings.file_format`)} id="WDX6" ct="CB" lsdata='{"3":"WDX7","5":"Microsoft Excel (*.xlsx)"}' type="text" readonly aria-readonly="false" value="Microsoft Excel (*.xlsx)" role="combobox"></span>
  <div ct="LIB_P" id="WDX7" role="listbox" style="display:none"><div ct="LIB_I" id="WDX8" data-itemkey="XLSX" data-itemvalue1="Microsoft Excel (*.xlsx)" role="option">Microsoft Excel (*.xlsx)</div><div ct="LIB_I" id="WDX9" data-itemkey="PDF" data-itemvalue1="Portable Document Format (*.pdf)" role="option">Portable Document Format (*.pdf)</div></div>
  <label id="WDXA" ct="L" lsdata='{"1":"WDXB","3":"Worksheet Name"}' for="WDXB">Worksheet Name</label>
  <span class="lsField"><input ${sidAttr(`${X}:view_xlsx.worksheet_title.1`)} id="WDXB" ct="I" lsdata='{}' type="text" value="" role="textbox"></span>
  <div id="WDXC" ct="B" lsdata='{"0":"Export","2":"EMPHASIZED"}' role="button">Export</div>
  <div id="WDXD" ct="B" lsdata='{"0":"Cancel"}' role="button">Cancel</div>
</div>`
    : "";
  return `<!doctype html><html lang="en"><head><title>My Orders</title></head><body>
<input id="fesrAppName" ct="I" type="hidden" value="ZTEST_ORDERS~ZTEST_ORDERS">
<div id="WD01" ct="PHM" lsdata='{"1":"My Orders"}'>My Orders</div>
<div id="WD02" ct="T" role="toolbar">
  <label id="WD03" ct="L" lsdata='{"1":"WD04","3":"View"}' for="WD04">View</label>
  <span class="lsField"><input ${sidAttr(`${ALV}.salv_wd_view_list`)} id="WD04" ct="CB" lsdata='{"3":"WD05","5":"[Standard View]"}' type="text" readonly aria-readonly="false" value="[Standard View]" role="combobox"></span>
  <div ct="LIB_P" id="WD05" role="listbox" style="display:none"><div ct="LIB_I" id="WD06" data-itemkey="0" data-itemvalue1="[Standard View]" role="option">[Standard View]</div><div ct="LIB_I" id="WD07" data-itemkey="1" data-itemvalue1="Open Orders" role="option">Open Orders</div></div>
  <div ${sidAttr(`${ALV}.salv_wd_export`)} id="WD08" ct="B" lsdata='{"0":"Export","4":"Export","9":true,"11":"sap-icon://excel-attachment","13":true,"14":"WD09","30":"ICON"}' role="button" aria-haspopup="true" title="Export">Export</div>
  <div ${sidAttr(`${ALV}.f_refresh`)} id="WD0A" ct="B" lsdata='{"0":"Refresh"}' role="button">Refresh</div>
  <div ${sidAttr(`${ALV}.f_delete`)} id="WD0B" ct="B" lsdata='{"0":"Delete"}' role="button">Delete</div>
  <div ${sidAttr(`${ALV}.f_complete`)} id="WD0C" ct="B" lsdata='{"0":"Complete"}' role="button">Complete</div>
  <div ${sidAttr(`${ALV}.salv_wd_settings`)} id="WD0D" ct="B" lsdata='{"0":"Open Settings","4":"Open Settings"}' role="button" style="width:20px;height:20px"><span class="icon"></span></div>
</div>
<div id="WD09" ct="POMN" role="menu" style="display:none;position:absolute;top:0;right:0;background:#fff"><div ct="POMNI" id="WD0E" lsdata='{"1":"Microsoft Excel (*.xlsx)"}' role="menuitem">Microsoft Excel (*.xlsx)</div><div ct="POMNI" id="WD0F" lsdata='{"1":"Portable Document Format (*.pdf)"}' role="menuitem">Portable Document Format (*.pdf)</div><div ct="POMNI" id="WD0G" lsdata='{"1":"Export As..."}' role="menuitem">Export As...</div></div>
<table id="WD10" ct="STCS" lsdata='{"10":"MULTI"}' ${sidAttr(`${ALV}.salv_wd_uie_table`)} crc="30" vcrc="5" fvcri="0" mtxhrc="1" data-fake-scroll><tbody>
<tr><td><div id="WD11" ct="HAR" lsdata='{"1":"Orders (30)"}'>Orders (30)</div></td></tr>
<tr><th lsmatrixrowindex="0" lsmatrixcolindex="0" subct="HC" lsdata='{"2":"SELECTIONCOLUMN"}'></th><th lsmatrixrowindex="0" lsmatrixcolindex="1" subct="HC" lsdata='{"7":"Order"}'>Order</th><th lsmatrixrowindex="0" lsmatrixcolindex="2" subct="HC" lsdata='{"7":"Customer"}'>Customer</th><th lsmatrixrowindex="0" lsmatrixcolindex="3" subct="HC" lsdata='{"7":"Status"}'>Status</th></tr>
${rows}</tbody></table>
${settings}
${exportAs}
<div id="ur-loading" ct="LA" style="display:none"></div>
${FAKE_LS}
</body></html>`;
}
