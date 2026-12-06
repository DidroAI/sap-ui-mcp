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
