import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { assessAction, assessControl } from "../../../src/surfaces/fiori/risk.js";
import { keyOf } from "../../../src/core/web-keys.js";
import type { ControlFacts } from "../../../src/surfaces/fiori/page/types.js";

const button = (text: string, more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Button", id: `__button${text.length}`, text, buttonType: "Default", ...more });
const V4 = "my.app::SalesOrderObjectPage--fe::";
const V2 = "my.app::sap.suite.ui.generic.template.ObjectPage.view.Details::C_Order--";
const dialog = (title: string, text = "", type = "sap.m.Dialog") => ({ dialog: { type, title, text } });

/** control, expected risk, expected rule */
const EN = { language: "en-US" };

const TABLE: [string, ControlFacts, "read" | "navigate" | "commit", string][] = [
  // ids of Fiori elements standard actions
  ["V4 footer Save", button("Save", { id: `${V4}FooterBar::StandardAction::Save`, buttonType: "Emphasized", inFooter: true }), "commit", "standard action that writes (id)"],
  ["V4 footer Save in another language", button("Sauvegarder", { id: `${V4}FooterBar::StandardAction::Save`, inFooter: true }), "commit", "standard action that writes (id)"],
  ["V4 table Create", button("Create", { id: `${V4}table::Items::LineItem::StandardAction::Create` }), "commit", "standard action that writes (id)"],
  ["V4 table Delete", button("Delete", { id: `${V4}table::Items::LineItem::StandardAction::Delete` }), "commit", "standard action that writes (id)"],
  ["V4 header Edit", button("Edit", { id: `${V4}StandardAction::Edit`, buttonType: "Emphasized" }), "commit", "creates a draft on the server, which locks the document (id)"],
  ["V4 footer Cancel", button("Cancel", { id: `${V4}FooterBar::StandardAction::Cancel`, inFooter: true }), "navigate", "standard action that does not write (id)"],
  ["V4 bound action", button("Set to Booked", { id: `${V4}DataFieldForAction::com.app.SetBooked` }), "commit", "back-end action (id)"],
  ["V2 activate", button("Save", { id: `${V2}activate`, buttonType: "Emphasized", inFooter: true }), "commit", "standard action that writes (id)"],
  ["V2 function import", button("Release Block", { id: `${V2}action::C_Order_Entities::ReleaseBlock` }), "commit", "back-end action (id)"],
  ["V2 edit", button("Edit", { id: `${V2}edit`, buttonType: "Emphasized" }), "commit", "creates a draft on the server, which locks the document (id)"],
  ["V2 object page header Edit (S/4 PO item)", { type: "sap.uxap.ObjectPageHeaderActionButton", id: "po.manage::sap.suite.ui.generic.template.ObjectPage.view.Details::C_PurchaseOrderItemTP--edit", text: "Edit" }, "commit", "creates a draft on the server, which locks the document (id)"],
  ["V2 Discard Draft", button("Discard Draft", { id: `${V2}discard` }), "navigate", "standard action that does not write (id)"],
  ["V4 Discard", button("Discard Draft", { id: `${V4}FooterBar::StandardAction::Discard` }), "navigate", "standard action that does not write (id)"],
  ["list report Go", button("Go", { id: `${V2}listReportFilter-btnGo`, buttonType: "Emphasized", inFilterBar: true }), "read", "value help, filter or search (id)"],
  ["V4 filter bar Go", button("Go", { id: `${V4}FilterBar-btnSearch`, buttonType: "Emphasized" }), "read", "value help, filter or search (id)"],
  ["adapt filters", button("Adapt Filters (1)", { id: `${V2}listReportFilter-btnFilters` }), "read", "value help, filter or search (id)"],
  // text
  ["Create by text", button("Create"), "commit", "text says it writes"],
  ["Post Goods Issue", button("Post Goods Issue"), "commit", "text says it writes"],
  ["Reject All Items", button("Reject All Items"), "commit", "text says it writes"],
  ["German Sichern", button("Sichern"), "commit", "text says it writes"],
  ["French Enregistrer", button("Enregistrer"), "commit", "text says it writes"],
  ["menu entry Delete", { type: "sap.ui.unified.MenuItem", id: "__item9", text: "Delete" }, "commit", "text says it writes"],
  ["Display Posting", button("Display Posting Details"), "navigate", "text says it does not write"],
  ["Cancel", button("Cancel", { buttonType: "Emphasized", inFooter: true }), "navigate", "text says it does not write"],
  ["Show Details", button("Show Details"), "navigate", "text says it does not write"],
  // a button that is not known to be safe is a commit
  ["a button nobody knows", button("Related Apps"), "commit", "button that is not known to be safe"],
  ["Apply", button("Apply"), "commit", "button that is not known to be safe"],
  ["Remove", button("Remove"), "commit", "text says it writes"],
  ["Assign", button("Assign"), "commit", "button that is not known to be safe"],
  ["Cancel Order", button("Cancel Order"), "commit", "text says it writes"],
  ["No inside a label (S/4 FPM_TEST_OVP)", button("Non-Validating Action"), "commit", "button that is not known to be safe"],
  ["Edit by its text only", button("Edit"), "commit", "button that is not known to be safe"],
  ["Sign Out", { type: "sap.m.StandardListItem", id: "__item7", text: "Sign Out", ...dialog("", "", "sap.m.Popover") }, "commit", "text says it writes"],
  ["Yes of a question that names no write", button("Yes", { ...dialog("Warning", "Do you want to continue?", "sap.m.MessageBox") }), "commit", "agrees to a dialog that is not known to be safe"],
  ["Yes of a delete question", button("Yes", { ...dialog("Delete", "Delete object 4711?", "sap.m.MessageBox") }), "commit", "agrees to a dialog that writes"],
  ["an icon with a press handler nobody knows", { type: "sap.ui.core.Icon", id: "__icon4", text: "", icon: "decline", handlers: ["onPress"] }, "commit", "control with a press handler that is not known to be safe"],
  ["an icon whose handler deletes", { type: "sap.ui.core.Icon", id: "__icon5", text: "", icon: "sys-cancel", handlers: ["onDeleteRow"] }, "commit", "press handler that writes"],
  // known safe: the words of the shared table, and what only opens or moves
  ["Back", button("Back"), "navigate", "text says it does not write"],
  ["No of a save question", button("No, do not save", { ...dialog("Save changes?", "", "sap.m.MessageBox") }), "navigate", "text says it does not write"],
  ["Close", button("Close", { buttonType: "Emphasized", ...dialog("Details") }), "navigate", "text says it does not write"],
  ["Refresh", button("Refresh"), "navigate", "text says it does not write"],
  ["Next", button("Next"), "navigate", "text says it does not write"],
  ["Sort", button("Sort"), "navigate", "text says it does not write"],
  ["Filter", button("Filter"), "navigate", "text says it does not write"],
  ["Expand All", button("Expand All"), "navigate", "text says it does not write"],
  ["Go by its text", button("Go"), "navigate", "text says it does not write"],
  ["Select All", button("Select All"), "navigate", "text says it does not write"],
  ["Help", button("Help"), "navigate", "text says it does not write"],
  ["a search icon without a text", button("", { icon: "search" }), "navigate", "icon says it does not write"],
  ["an icon nobody knows, without a text", button("", { icon: "wrench" }), "commit", "button that is not known to be safe"],
  ["a link without an address", { type: "sap.m.Link", id: "__link2", text: "Sold-To Party 4711" }, "navigate", "link"],
  ["a link that says it deletes", { type: "sap.m.Link", id: "__link3", text: "Delete" }, "commit", "text says it writes"],
  ["a button that opens a menu", { type: "sap.m.MenuButton", id: "__mb1", text: "Actions" }, "navigate", "button that opens a menu"],
  ["the overflow button of a toolbar", button("", { id: "app--toolbar-overflowButton", icon: "overflow" }), "read", "value help, filter or search (id)"],
  ["a text with no press handler", { type: "sap.m.Text", id: "__text1", text: "Delete" }, "navigate", "default"],
  // press handler
  ["handler onSave", button("Done", { handlers: ["onSave"] }), "commit", "press handler that writes"],
  // type and place
  ["emphasized footer button", button("Finish", { buttonType: "Emphasized", inFooter: true }), "commit", "emphasized button of a footer toolbar"],
  ["plain footer button", button("Finish", { inFooter: true }), "commit", "button that is not known to be safe"],
  ["emphasized dialog button", button("Assign", { buttonType: "Emphasized", ...dialog("Assign Responsible") }), "commit", "button of a dialog that is not known to be safe"],
  ["OK of a delete question", button("OK", { buttonType: "Emphasized", ...dialog("Delete", "Delete object 4711?", "sap.m.MessageBox") }), "commit", "agrees to a dialog that writes"],
  ["OK of a sign-out question", button("OK", { buttonType: "Emphasized", ...dialog("Sign Out", "Are you sure you want to sign out?", "sap.m.MessageBox") }), "commit", "agrees to a dialog that writes"],
  ["OK of a message", button("OK", { buttonType: "Emphasized", dialog: { type: "sap.m.MessageBox", title: "Information", text: "The list was refreshed.", icon: "information", buttons: ["OK"] } }), "navigate", "agrees to a dialog"],
  ["OK of a value help", button("OK", { buttonType: "Emphasized", inValueHelp: true, ...dialog("Sold-to Party", "Items (215) Create Date") }), "navigate", "agrees to a dialog"],
  ["OK of a view settings dialog, by its type", button("OK", { buttonType: "Emphasized", ...dialog("Ansicht", "", "sap.m.ViewSettingsDialog") }), "navigate", "agrees to a filter, sort or layout dialog"],
  ["OK of a p13n popup, by its type", button("OK", { buttonType: "Emphasized", ...dialog("Ansicht", "", "sap.m.p13n.Popup") }), "navigate", "agrees to a filter, sort or layout dialog"],
  ["a button of a value help", button("Advanced Search", { inValueHelp: true, ...dialog("Sold-to Party") }), "read", "button of a filter bar or value help"],
  ["Save in a filter bar (a view)", button("Save View", { inFilterBar: true }), "commit", "text says it writes"],
  // things that are not buttons
  ["tile named Create Sales Orders", { type: "sap.m.GenericTile", id: "__tile3", text: "Create Sales Orders" }, "navigate", "row, tile, tab or list entry"],
  ["table row", { type: "sap.m.ColumnListItem", id: "x-__clone3", text: "" }, "navigate", "row, tile, tab or list entry"],
  ["tab", { type: "sap.m.IconTabFilter", id: "x-anchor", text: "Delete Log" }, "navigate", "row, tile, tab or list entry"],
  ["link to a launchpad app", { type: "sap.m.Link", id: "__link1", text: "Create Order", href: "#SalesOrder-create" }, "navigate", "link to a launchpad app"],
  ["link with an address", { type: "sap.m.Link", id: "__link6", text: "Supplier 100", href: "https://supplier.example/100" }, "navigate", "link with an address"],
  ["entry of a menu popover", { type: "sap.m.StandardListItem", id: "__item4", text: "Delete Variant", ...dialog("", "", "sap.m.Popover") }, "commit", "text says it writes"],
  ["entry of a list", { type: "sap.m.StandardListItem", id: "__item5", text: "Create Sales Orders - VA01" }, "navigate", "row, tile, tab or list entry"],
  // review S9(b): the main part of a split menu button runs an action, judged as a button
  ["split menu button with a neutral text", { type: "sap.m.MenuButton", id: "__mb2", text: "Assign", menuOnly: false }, "commit", "button that is not known to be safe"],
  ["menu button that only opens its menu", { type: "sap.m.MenuButton", id: "__mb3", text: "Assign", menuOnly: true }, "navigate", "button that only opens its menu"],
  // review S9(c), S9(e): a press handler, a text that writes and a function code in the address win over the address and the link
  [
    "link Delete with onDelete and an address that runs a function",
    { type: "sap.m.Link", id: "__link7", text: "Delete", href: "#Shell-startGUI?sap-ui2-tcode=*VA02%20;DYNP_OKCODE=SICH", handlers: ["onDelete"] },
    "commit",
    "address carries a function code or does not decode",
  ],
  ["link Delete with onDelete and a plain address", { type: "sap.m.Link", id: "__link8", text: "Delete", href: "#SalesOrder-display", handlers: ["onDelete"] }, "commit", "press handler that writes"],
  ["link Delete to a site", { type: "sap.m.Link", id: "__link9", text: "Delete", href: "https://x.example/delete?id=1" }, "commit", "text says it writes"],
  ["link Delete with a javascript: address", { type: "sap.m.Link", id: "__link10", text: "Delete", href: "javascript:void(0)" }, "commit", "text says it writes"],
  ["link Assign to Me with onAssign", { type: "sap.m.Link", id: "__link11", text: "Assign to Me", handlers: ["onAssign"] }, "commit", "button that is not known to be safe"],
  ["smart link with onAssign", { type: "sap.ui.comp.navpopover.SmartLink", id: "__link12", text: "4711", handlers: ["onAssign"] }, "commit", "control with a press handler that is not known to be safe"],
  ["smart link with its own handler", { type: "sap.ui.comp.navpopover.SmartLink", id: "__link13", text: "4711", handlers: ["_linkPressed"] }, "navigate", "link"],
  ["link to an app with onAssign", { type: "sap.m.Link", id: "__link14", text: "4711", href: "#SalesOrder-display", handlers: ["onAssign"] }, "commit", "button that is not known to be safe"],
  // An address that starts the app in edit or create mode (a draft), on a link or a tile, as open judges it.
  ["link to create mode", { type: "sap.m.Link", id: "__link20", text: "Create", href: "#SalesOrder-manageSalesOrderV2?preferredMode=create" }, "commit", "address opens the app in edit mode (a draft)"],
  ["tile to create mode", { type: "sap.m.GenericTile", id: "__tile20", text: "Create Sales Orders", href: "#SalesOrder-manageSalesOrderV2?preferredMode=create" }, "commit", "address opens the app in edit mode (a draft)"],
  ["link to a draft", { type: "sap.m.Link", id: "__link21", text: "4711", href: "#X-manage&/C_X(ID='1',IsActiveEntity=false)" }, "commit", "address opens the app in edit mode (a draft)"],
  ["tile to a draft", { type: "sap.m.GenericTile", id: "__tile21", text: "Draft", href: "#X-manage&/C_X(ID='1',IsActiveEntity=false)" }, "commit", "address opens the app in edit mode (a draft)"],
  ["link to a Web Dynpro app in edit mode", { type: "sap.m.Link", id: "__link22", text: "Questions", href: "#Q-manage?change_mode=EDIT" }, "commit", "address opens the app in edit mode (a draft)"],
  ["tile whose address runs a function", { type: "sap.m.GenericTile", id: "__tile9", text: "Goods Receipt", href: "#Shell-startGUI?sap-ui2-tcode=*MIGO%20DYNP_OKCODE=POST" }, "commit", "address carries a function code or does not decode"],
  // review S9(d): OK or the emphasized button of a question that is not known to be safe
  ["emphasized OK of a question", button("OK", { buttonType: "Emphasized", ...dialog("Confirmation", "Assign order 4711 to supplier 100?", "sap.m.MessageBox") }), "commit", "confirms a question"],
  ["plain OK of a question", button("OK", { ...dialog("Confirmation", "Assign order 4711 to supplier 100?", "sap.m.MessageBox") }), "commit", "confirms a question"],
  ["Continue of a question", button("Continue", { ...dialog("Warning", "Assign the stock to plant 1010?") }), "commit", "confirms a question"],
  // SAP-97: "Transfer" is a commit word: the question names the write.
  ["Continue of a question that names a transfer", button("Continue", { ...dialog("Warning", "Transfer the stock to plant 1010?") }), "commit", "agrees to a dialog that writes"],
  ["emphasized Assign of a question", button("Assign", { buttonType: "Emphasized", ...dialog("Assign", "Assign order 4711?") }), "commit", "confirms a question"],
  ["OK of a confirmation without a question mark, by its icon", button("OK", { dialog: { type: "sap.m.MessageBox", title: "Confirmation", text: "Assign order 4711", icon: "sys-help-2" } }), "commit", "confirms a question"],
  ["Cancel of a question", button("Cancel", { ...dialog("Confirmation", "Assign order 4711 to supplier 100?", "sap.m.MessageBox") }), "navigate", "text says it does not write"],
  ["OK of a value help that holds a question mark", button("OK", { buttonType: "Emphasized", inValueHelp: true, ...dialog("Supplier", "Items (3) Approved?") }), "navigate", "agrees to a dialog"],
  // review S9(f): an act word wins over a safe word; "Close" with an object acts on it
  ["Close Order", button("Close Order"), "commit", "button that is not known to be safe"],
  ["Close Notification", button("Close Notification"), "commit", "button that is not known to be safe"],
  ["Close Period", button("Close Period"), "commit", "button that is not known to be safe"],
  ["Print Overview", button("Print Overview"), "commit", "button that is not known to be safe"],
  ["Copy Details", button("Copy Details"), "commit", "button that is not known to be safe"],
  ["Execute Check", button("Execute Check"), "commit", "button that is not known to be safe"],
  ["Auftrag beenden", button("Auftrag beenden"), "commit", "button that is not known to be safe"],
  ["Preview and Print", button("Preview and Print"), "commit", "button that is not known to be safe"],
  ["Close Dialog", button("Close Dialog"), "navigate", "text says it does not write"],
  ["Close Details", button("Close Details"), "navigate", "text says it does not write"],
  ["Print Preview", button("Print Preview"), "navigate", "text says it does not write"],
  ["Output Preview", button("Output Preview"), "navigate", "text says it does not write"],
  ["Display Print Preview", button("Display Print Preview"), "navigate", "text says it does not write"],
  // review round 2, F6: "Close" with more than a part of the screen acts on what it names; only "<act word> Preview" issues nothing
  ["Close Previous Period", button("Close Previous Period"), "commit", "button that is not known to be safe"],
  ["Close the Previous Period", button("Close the Previous Period"), "commit", "button that is not known to be safe"],
  ["Close Next Period", button("Close Next Period"), "commit", "button that is not known to be safe"],
  ["Close Task and Show Next", button("Close Task and Show Next"), "commit", "button that is not known to be safe"],
  ["Close Notification and Display", button("Close Notification and Display"), "commit", "button that is not known to be safe"],
  ["Close Order and Next", button("Close Order and Next"), "commit", "button that is not known to be safe"],
  ["Close Other Orders", button("Close Other Orders"), "commit", "button that is not known to be safe"],
  ["Close Status", button("Close Status"), "commit", "button that is not known to be safe"],
  ["Exit Full Screen Mode (an icon's tooltip)", button("Exit Full Screen Mode", { icon: "exit-full-screen" }), "navigate", "text says it does not write"],
  ["Close Side Panel", button("Close Side Panel"), "navigate", "text says it does not write"],
  ["Close Print Preview", button("Close Print Preview"), "navigate", "text says it does not write"],
  ["Close Selection", button("Close Selection"), "navigate", "text says it does not write"],
  ["Header Output Preview", button("Header Output Preview"), "navigate", "text says it does not write"],
  ["Print with Preview", button("Print with Preview"), "commit", "button that is not known to be safe"],
  ["Print Without Preview", button("Print Without Preview"), "commit", "button that is not known to be safe"],
  ["Issue Output Preview", button("Issue Output Preview"), "commit", "button that is not known to be safe"],
  ["Issue Output (Preview)", button("Issue Output (Preview)"), "commit", "button that is not known to be safe"],
  ["Execute in Preview Mode", button("Execute in Preview Mode"), "commit", "button that is not known to be safe"],
  // review P0 #2: only a print or output word goes with a preview
  ["Email Preview", button("Email Preview"), "commit", "button that is not known to be safe"],
  ["Trigger Preview", button("Trigger Preview"), "commit", "button that is not known to be safe"],
  ["Execute Print Preview", button("Execute Print Preview"), "commit", "button that is not known to be safe"],
  ["Mailvorschau", button("Mailvorschau"), "commit", "button that is not known to be safe"],
  ["Preview of Email", button("Preview of Email"), "commit", "button that is not known to be safe"],
  // follow-up of #126: a second function joined to the safe word, a posting noun; a "/" in a term joins nothing
  ["Refresh and Settle", button("Refresh and Settle"), "commit", "button that is not known to be safe"],
  ["Refresh/Settle", button("Refresh/Settle"), "commit", "button that is not known to be safe"],
  ["Display and Settle", button("Display and Settle"), "commit", "button that is not known to be safe"],
  ["Reset Status", button("Reset Status"), "commit", "button that is not known to be safe"],
  ["Purge History", button("Purge History"), "commit", "button that is not known to be safe"],
  ["Reset Filter", button("Reset Filter"), "navigate", "text says it does not write"],
  ["Refresh with Posting", button("Refresh with Posting"), "commit", "text says it writes"],
  ["Other G/L Account", button("Other G/L Account"), "navigate", "text says it does not write"],
  // review round 2, F4: a question in a popover or an action sheet; a question that also says input will be lost
  ["OK of a question in a popover", button("OK", dialog("Question", "Assign order 4711 to supplier 100?", "sap.m.Popover")), "commit", "confirms a question"],
  ["emphasized OK of a question in a popover", button("OK", { buttonType: "Emphasized", ...dialog("Question", "Assign order 4711 to supplier 100?", "sap.m.Popover") }), "commit", "confirms a question"],
  ["Continue of a question in an action sheet", button("Continue", dialog("", "Assign order 4711 to supplier 100?", "sap.m.ActionSheet")), "commit", "confirms a question"],
  [
    "emphasized Reassign of a question that says comments will be lost",
    button("Reassign", { buttonType: "Emphasized", dialog: { type: "sap.m.MessageBox", title: "Reassign", text: "Reassign task 4711 to John Smith? Your comments will be lost.", icon: "sys-help-2" } }),
    "commit",
    "confirms a question",
  ],
  [
    "OK of a question that says comments will be lost",
    button("OK", { buttonType: "Emphasized", dialog: { type: "sap.m.MessageBox", title: "Question", text: "Reassign task 4711 to John Smith? Your comments will be lost.", icon: "sys-help-2" } }),
    "commit",
    "confirms a question",
  ],
  ["Assign of a question that says entered data will be lost", button("Assign", dialog("Assign", "Assign order 4711 to supplier 100? Entered data will be lost.")), "commit", "button of a dialog that is not known to be safe"],
  [
    "OK of a question whether to leave",
    button("OK", dialog("Warning", "Warning Your entries will be lost when you leave this page. Do you want to continue? OK Cancel", "sap.m.MessageBox")),
    "navigate",
    "leaves the page, unsaved input is lost",
  ],
  ["Proceed of a question whether to leave", button("Proceed", dialog("Warning", "Leave this page? Your entries will be lost.", "sap.m.MessageBox")), "navigate", "leaves the page, unsaved input is lost"],
  ["Stay of a question whether to leave", button("Stay", dialog("Warning", "Your entries will be lost when you leave this page. Leave Page Stay", "sap.m.MessageBox")), "navigate", "leaves the page, unsaved input is lost"],
  ["emphasized Cancel of a question", button("Cancel", { buttonType: "Emphasized", ...dialog("Confirmation", "Assign order 4711?", "sap.m.MessageBox") }), "navigate", "text says it does not write"],
  ["Reject-typed Cancel of a question", button("Cancel", { buttonType: "Reject", ...dialog("Discard", "Discard your changes?") }), "navigate", "text says it does not write"],
  ["emphasized No of a question", button("No", { buttonType: "Emphasized", ...dialog("Question", "Assign order 4711?", "sap.m.MessageBox") }), "navigate", "text says it does not write"],
  [
    "OK of an error whose details hold an address with a query",
    button("OK", {
      buttonType: "Emphasized",
      dialog: { type: "sap.m.MessageBox", title: "Error", text: "Request failed: /sap/opu/odata/sap/API_SALES_ORDER_SRV/A_SalesOrder?$filter=SalesOrder eq '4711'", icon: "error", buttons: ["OK"] },
    }),
    "navigate",
    "agrees to a dialog",
  ],
  ["emphasized Close of that error", button("Close", { buttonType: "Emphasized", ...dialog("Error", "Request failed: /sap/opu/odata/sap/X/Y?$filter=a", "sap.m.MessageBox") }), "navigate", "text says it does not write"],
  ["OK of a question with an interrobang", button("OK", dialog("Assignment", "Assign order 4711 to supplier 100‽", "sap.m.MessageBox")), "commit", "confirms a question"],
  // review round 2, F5: a link's handler moves only when its name says so, as words; a Web GUI address that skips the first screen runs it
  ["link Unlink with onUnlink", { type: "sap.m.Link", id: "__link15", text: "Unlink", handlers: ["onUnlink"] }, "commit", "button that is not known to be safe"],
  ["link with onLinkDocument", { type: "sap.m.Link", id: "__link16", text: "Link Document", handlers: ["onLinkDocument"] }, "commit", "button that is not known to be safe"],
  ["link Reopen with onReopen", { type: "sap.m.Link", id: "__link17", text: "Reopen", handlers: ["onReopen"] }, "commit", "button that is not known to be safe"],
  ["link Open Period with onOpenPeriod", { type: "sap.m.Link", id: "__link18", text: "Open Period", handlers: ["onOpenPeriod"] }, "commit", "button that is not known to be safe"],
  ["link with onAssignDetail", { type: "sap.m.Link", id: "__link19", text: "Assign to Me", handlers: ["onAssignDetail"] }, "commit", "button that is not known to be safe"],
  ["link with handleShowAndClaim", { type: "sap.m.Link", id: "__link20", text: "Claim", handlers: ["handleShowAndClaim"] }, "commit", "button that is not known to be safe"],
  ["link with onRerouteOrder", { type: "sap.m.Link", id: "__link21", text: "Reroute", handlers: ["onRerouteOrder"] }, "commit", "button that is not known to be safe"],
  ["link with onAssignAndShow", { type: "sap.m.Link", id: "__link22", text: "Assign to Me", handlers: ["onAssignAndShow"] }, "commit", "button that is not known to be safe"],
  ["link with onNavToDetail", { type: "sap.m.Link", id: "__link23", text: "4711", handlers: ["onNavToDetail"] }, "navigate", "link"],
  ["link with Fiori elements' navigation handler", { type: "sap.m.Link", id: "__link24", text: "4711", handlers: ["onDataFieldWithNavigationPath"] }, "navigate", "link"],
  ["link with onLinkPress that shows a value", { type: "sap.m.Link", id: "__link25", text: "4711", handlers: ["onLinkPress"] }, "navigate", "link"],
  ["link with onDraftLinkPressed", { type: "sap.m.Link", id: "__link29", text: "Draft", handlers: ["onDraftLinkPressed"] }, "navigate", "link"],
  ["link with onAssignLinkPress", { type: "sap.m.Link", id: "__link30", text: "Assign to Me", handlers: ["onAssignLinkPress"] }, "commit", "button that is not known to be safe"],
  ["link to a site with openExternalLink", { type: "sap.m.Link", id: "__link26", text: "Supplier site", href: "https://supplier.example/100", handlers: ["openExternalLink"] }, "navigate", "link with an address"],
  [
    "link to Web GUI that skips a transaction's first screen",
    { type: "sap.m.Link", id: "__link27", text: "Run", href: "/sap/bc/gui/sap/its/webgui?~transaction=*SA38%20RS38M-PROGRAMM=ZDEL" },
    "commit",
    "address carries a function code or does not decode",
  ],
  ["link whose javascript: address a tab splits", { type: "sap.m.Link", id: "__link28", text: "Delete", href: "java\tscript:del()#SalesOrder-x" }, "commit", "address runs a script"],
  // review round 2, F3: a table's Export is a split menu button; exporting reads
  [
    "V4 table Export (a split menu button)",
    { type: "sap.m.OverflowToolbarMenuButton", id: "so.manage::SalesOrderList--fe::table::SalesOrderManage::LineItem-export", text: "Export", icon: "excel-attachment", menuOnly: false },
    "read",
    "value help, filter or search (id)",
  ],
  [
    "V4 table Export, the main part of its split button",
    button("", { id: "so.manage::SalesOrderList--fe::table::SalesOrderManage::LineItem-export-internalSplitBtn-textButton", icon: "excel-attachment", menuOnly: false }),
    "read",
    "value help, filter or search (id)",
  ],
  ["V2 table Export, the main part of its split button", button("", { id: `${V2}ItemsFacet::Table-btnExcelExport-internalSplitBtn-textButton`, icon: "excel-attachment", menuOnly: false }), "read", "value help, filter or search (id)"],
];

describe("fiori risk table", () => {
  for (const [name, facts, risk, rule] of TABLE)
    test(name, () => {
      const a = assessControl(facts, EN);
      expect({ risk: a.risk, rule: a.rule }).toEqual({ risk, rule });
    });

  test("in a language the word table does not cover, a button is safe by its id alone", () => {
    for (const language of ["ja", "pt-BR", "", undefined]) {
      const ctx = { language };
      for (const text of ["Back", "Close", "Refresh", "Show Details", "Voltar", "戻る"]) expect([text, assessControl(button(text), ctx).risk]).toEqual([text, "commit"]);
      expect(assessControl(button("Cancel", { buttonType: "Emphasized", inFooter: true }), ctx).risk).toBe("commit");
      // By id, by type and by place nothing changes.
      expect(assessControl(button("キャンセル", { id: `${V4}FooterBar::StandardAction::Cancel`, inFooter: true }), ctx).risk).toBe("navigate");
      expect(assessControl(button("実行", { id: `${V2}listReportFilter-btnGo`, inFilterBar: true }), ctx).risk).toBe("read");
      expect(assessControl(button("保存", { id: `${V4}FooterBar::StandardAction::Save` }), ctx).risk).toBe("commit");
      expect(assessControl({ type: "sap.m.IconTabFilter", id: "x-anchor", text: "明細" }, ctx).risk).toBe("navigate");
      expect(assessControl({ type: "sap.m.ColumnListItem", id: "x-__clone3", text: "" }, ctx).risk).toBe("navigate");
      expect(assessControl(button("OK", { dialog: { type: "sap.m.MessageBox", title: "情報", text: "完了", icon: "information", buttons: ["OK"] } }), ctx).risk).toBe("navigate");
      // Commit words are read in every language.
      expect(assessControl(button("Gravar"), ctx).rule).toBe("text says it writes");
    }
    expect(assessControl(button("Zurück"), { language: "de-DE" }).risk).toBe("navigate");
    expect(assessControl(button("Actualiser"), { language: "fr" }).risk).toBe("navigate");
    expect(assessControl(button("Buscar"), { language: "es-ES" }).risk).toBe("navigate");
  });

  test("an id that an app may give its own control decides only where its text and its handlers do not write or act", () => {
    const at = (id: string, text: string, more: Partial<ControlFacts> = {}, language = "en-US") => assessControl(button(text, { id, ...more }), { language }).risk;
    for (const [id, text] of [
      ["app--share", "Release"],
      ["app--close", "Post Document"],
      ["app--close", "Print"],
      ["app--cancel", "Cancel Order"],
      ["app--back", "Freigeben"],
      ["app--bar-btnClear", "Release Items"],
      ["app--bar-btnClear", "Löschen"],
      ["app--bar-btnGo", "Post"],
      ["app--btnGo", "Execute"],
      ["app--btnGo", "Start"],
      ["app--items-btnSearch", "Run"],
      ["app--close", "Settle"],
      ["app--cancel", "Purge"],
      ["app--share", "Reset Status"],
      ["app--cancel", "Rejeter"],
      ["app--supplier-valueHelp", "Create"],
      ["app--supplier-valueHelp-settle", "Settle"],
      ["app--items-searchField-settle", "Settle"],
    ] as const)
      expect([id, text, at(id, text)]).toEqual([id, text, "commit"]);
    for (const h of ["onApprove", "onPostInvoice", "onExecutePayment", "onSettle", "onPay"]) expect([h, at("app--close", "締め", { handlers: [h] }, "ja")]).toEqual([h, "commit"]);
    // The plain texts, a language the lists do not cover, and handlers that only close or answer the event.
    for (const [id, text] of [["app--cancel", "Cancel"], ["app--close", "Close"], ["app--bar-btnClear", "Clear"], ["app--share", "Share"], ["app--supplier-valueHelp", ""], ["app--items-searchField", ""]] as const)
      expect([id, text, at(id, text)]).not.toEqual([id, text, "commit"]);
    for (const h of ["onCancelPress", "onCancelEdit", "onCloseCreateDialog", "onCreateDialogCancel", "(anonymous)", "e"]) expect([h, at("app--cancel", "キャンセル", { handlers: [h] }, "ja")]).toEqual([h, "navigate"]);
    expect(at("app--release-vhi", "", { type: "sap.ui.core.Icon", icon: "value-help", handlers: ["onValueHelpReleaseCode"] })).toBe("read");
    // What SAP calls a filter bar's Go and Clear, and Discard Draft, where the word acts or deletes elsewhere.
    for (const [text, language] of [["Start", "de-DE"], ["Lancer", "fr-FR"], ["Ejecutar", "es-ES"]] as const) expect([text, at("app--bar-btnGo", text, { inFilterBar: true }, language)]).toEqual([text, "read"]);
    for (const text of ["Löschen", "Borrar", "Limpiar"]) expect([text, at("app--bar-btnClear", text, { inFilterBar: true })]).toEqual([text, "read"]);
    expect(at(`${V2}discard`, "Rejeter", {}, "fr-FR")).toBe("navigate");
    for (const id of ["cancel", "discard"]) expect([id, at(`${V2}${id}`, "Annuler les modifications", {}, "fr-FR")]).toEqual([id, "navigate"]);
    // A plain Cancel whose handler says what it leaves; one that names more is judged by it.
    for (const h of ["onCancelCreate", "onCreateCancel", "onCancelSaveVariant", "onCancelDelete"]) expect([h, at("app--cancel", "Cancel", { handlers: [h] })]).toEqual([h, "navigate"]);
    for (const h of ["onCancelAndDelete", "onCancelPost"]) expect([h, at("app--cancel", "Cancel", { handlers: [h] })]).toEqual([h, "commit"]);
    for (const text of ["Cancel Editing", "Cancel Edit", "Cancel Changes"]) expect([text, at(`${V2}cancel`, text)]).toEqual([text, "navigate"]);
    for (const [text, language] of [["Elimina bozza", "it-IT"], ["Concept verwijderen", "nl-NL"]] as const) expect([text, at(`${V2}discard`, text, {}, language)]).toEqual([text, "navigate"]);
    // "Close" with an object ends the object; with a part of the screen, or alone, it leaves the screen.
    for (const id of ["app--close", "app--cancel", "app--back"]) {
      for (const text of ["Close Order", "Close Order and Show Next", "Finish Task", "Auftrag schließen", "Vorgang beenden", "Fermer la commande", "Terminer la commande", "Cerrar pedido", "Finalizar pedido"]) expect([id, text, at(id, text)]).toEqual([id, text, "commit"]);
      for (const text of ["Close", "Close Dialog", "Close Overview", "Close (Esc)", "Exit without saving", "Back", "Fenster schließen", "Ohne Speichern beenden", "Fermer l'aperçu", "Terminer", "Cerrar ventana", "閉じる"]) expect([id, text, at(id, text)]).toEqual([id, text, "navigate"]);
    }
    // SAP's own standard actions decide whatever their text says.
    expect(at(`${V4}FooterBar::StandardAction::Cancel`, "Annuler les modifications", {}, "fr-FR")).toBe("navigate");
  });

  test("review round 2, F6: in German, French and Spanish, Close with an object acts on it, and Terminer, Finalizar finish", () => {
    const commits: [string, string][] = [
      ["Auftrag beenden und anzeigen", "de-DE"],
      ["Vorperiode schließen", "de-DE"],
      ["Fermer la période précédente", "fr-FR"],
      ["Cerrar período anterior", "es-ES"],
      ["Cerrar pedido y mostrar siguiente", "es-ES"],
      ["Terminer", "fr-FR"],
      ["Finalizar", "es-ES"],
    ];
    for (const [text, language] of commits) expect([text, assessControl(button(text), { language }).risk]).toEqual([text, "commit"]);
    const views: [string, string][] = [
      ["Fenster schließen", "de-DE"],
      ["Positionsübersicht schließen", "de-DE"],
      ["Ausgabevorschau", "de-DE"],
      ["Beenden", "de-DE"],
      ["Fermer", "fr-FR"],
      ["Fermer l'aperçu", "fr-FR"],
      ["Cerrar la ventana", "es-ES"],
    ];
    for (const [text, language] of views) expect([text, assessControl(button(text), { language }).rule]).toEqual([text, "text says it does not write"]);
  });

  test("the reason names the control", () => {
    expect(assessControl(button("Save")).reason).toBe('button "Save": text says it writes');
    expect(assessControl(button("Apply"), EN).reason).toBe('button "Apply": button that is not known to be safe');
  });
});

describe("fiori actions", () => {
  const save = button("Save", { id: `${V4}FooterBar::StandardAction::Save` });
  test("press, click and select follow the control", () => {
    for (const d of ["press", "click", "select", "dblclick"]) expect(assessAction({ do: d, id: "x" }, save).risk).toBe("commit");
    expect(assessAction({ do: "press", id: "x" }, button("Go", { id: "a--listReportFilter-btnGo" })).risk).toBe("read");
  });
  test("input is unsaved until a button saves it; filters and value helps change nothing", () => {
    const field: ControlFacts = { type: "sap.m.Input", id: "a--Description", text: "" };
    expect(assessAction({ do: "set", id: "x", value: "1" }, field).risk).toBe("navigate");
    expect(assessAction({ do: "check", id: "x" }, { ...field, type: "sap.m.CheckBox" }).risk).toBe("navigate");
    expect(assessAction({ do: "set", id: "x", value: "1" }, { ...field, inFilterBar: true }).risk).toBe("read");
    expect(assessAction({ do: "combo", id: "x", key: "A" }, { ...field, inValueHelp: true }).risk).toBe("read");
    expect(assessAction({ do: "f4", id: "x" }, field).risk).toBe("read");
    expect(assessAction({ do: "scroll", how: "down" }, undefined).risk).toBe("read");
  });
  test("keys", () => {
    expect(keyOf({ do: "key", key: 0 })?.press).toBe("Enter");
    expect(keyOf({ do: "key", key: "escape" })?.press).toBe("Escape");
    expect(keyOf({ do: "key", key: 12 })?.press).toBe("Escape");
    expect(keyOf({ do: "key", key: "Ctrl+S" })?.risk).toBe("commit");
    expect(keyOf({ do: "key", key: 8 })).toBeUndefined();
    expect(assessAction({ do: "key", key: "Enter" }, undefined).risk).toBe("navigate");
    expect(assessAction({ do: "key", key: 11 }, undefined).risk).toBe("commit");
    expect(assessAction({ do: "key", key: "Control+Enter" }, undefined).risk).toBe("commit");
    expect(assessAction({ do: "key", key: "F8" }, undefined).risk).toBe("commit");
  });
  test("Enter is a commit when it would press a button that writes", () => {
    expect(assessAction({ do: "key", key: "Enter" }, undefined, { focused: save }).risk).toBe("commit");
    expect(assessAction({ do: "key", key: 0 }, undefined, { focused: { type: "sap.m.Input", id: "i", text: "" }, dialogDefault: button("Delete", dialog("Delete")) }).risk).toBe("commit");
    expect(assessAction({ do: "key", key: 0 }, undefined, { dialogDefault: button("OK", { inValueHelp: true, ...dialog("Customer") }) }).risk).toBe("navigate");
  });
  test("Enter and Space on a focused button that is not known to be safe are commits", () => {
    const apply = button("Apply");
    expect(assessAction({ do: "key", key: "Enter" }, undefined, { ...EN, focused: apply }).risk).toBe("commit");
    expect(assessAction({ do: "key", key: "Space" }, undefined, { ...EN, focused: apply }).risk).toBe("commit");
    expect(assessAction({ do: "key", key: "Space" }, undefined, { ...EN, focused: save }).reason).toContain("Space would press");
    expect(assessAction({ do: "key", key: "Space" }, undefined, { ...EN, focused: button("Close") }).risk).toBe("navigate");
    expect(assessAction({ do: "key", key: "Space" }, undefined, { ...EN, focused: { type: "sap.m.CheckBox", id: "c", text: "Flag" } }).risk).toBe("navigate");
    // Space does not press a dialog's default button.
    expect(assessAction({ do: "key", key: "Space" }, undefined, { ...EN, dialogDefault: button("Delete", dialog("Delete")) }).risk).toBe("navigate");
    // The language decides for the focused button too.
    expect(assessAction({ do: "key", key: "Enter" }, undefined, { language: "ja", focused: button("Close") }).risk).toBe("commit");
  });
  test("an id the screen does not have fails as no such control, before any risk is judged", () => {
    for (const d of ["press", "click", "select", "dblclick", "set"]) expect(() => assessAction({ do: d, id: "ghost", value: "1" }, undefined, EN)).toThrow('No control "ghost" on this screen');
    // Without an id there is no control to name: a press still cannot be ruled safe.
    expect(assessAction({ do: "press" }, undefined, EN).risk).toBe("commit");
  });
  test("check on a toggle button is a press of that button", () => {
    expect(assessAction({ do: "check", id: "x" }, { type: "sap.m.ToggleButton", id: "t", text: "Block" }, EN).risk).toBe("commit");
  });
  test("an action the surface does not know cannot be ruled safe", () => {
    expect(assessAction({ do: "drag", id: "x" }, save).risk).toBe("commit");
  });
  test("a Save button is refused with writes off and runs with writes on", () => {
    const a = assessAction({ do: "press", id: "Save" }, save);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), { do: "press", id: "Save" }, a)).toMatchObject({ run: false, refused: expect.stringContaining("writes are off") });
    expect(decide(policyFromEnv({ SAP_WRITE: "on" }), { do: "press", id: "Save" }, a)).toEqual({ run: true });
  });
  test("Edit creates a draft: refused with writes off, runs with writes on; Discard Draft runs (live 2026-11-23, #32)", () => {
    const edit: ControlFacts = { type: "sap.uxap.ObjectPageHeaderActionButton", id: "po::sap.suite.ui.generic.template.ObjectPage.view.Details::C_PurchaseOrderItemTP--edit", text: "Edit" };
    const a = assessAction({ do: "press", id: "C_PurchaseOrderItemTP--edit" }, edit, EN);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), { do: "press", id: "C_PurchaseOrderItemTP--edit" }, a)).toMatchObject({ run: false, refused: expect.stringContaining("creates a draft") });
    expect(a.reason).toContain("draft");
    expect(decide(policyFromEnv({ SAP_WRITE: "on" }), { do: "press", id: "C_PurchaseOrderItemTP--edit" }, a)).toEqual({ run: true });
    const discard = assessAction({ do: "press", id: "discard" }, button("Discard Draft", { id: `${V2}discard` }), EN);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), { do: "press", id: "discard" }, discard).run).toBe(true);
  });
});

describe("Fiori: signing out is its own risk", () => {
  test("Sign Out is flagged closes and refused even with writing on", () => {
    const a = assessAction({ do: "press", id: "__button9" }, button("Sign Out"), EN);
    expect(a).toMatchObject({ risk: "commit", closes: true });
    expect(decide(policyFromEnv({ SAP_WRITE: "on" }), { do: "press", id: "__button9" }, a).run).toBe(false);
    expect(assessAction({ do: "press", id: "__button4" }, button("Back"), EN).closes).toBeUndefined();
  });
  test("the OK of the launchpad's question whether to sign out ends the logon too; its Cancel does not", () => {
    const signOut = dialog("Sign Out", "Are you sure you want to sign out? OK Cancel", "sap.m.MessageBox");
    const ok = button("OK", { id: "__mbox-btn-0", buttonType: "Emphasized", ...signOut });
    const press = { do: "press", id: "__mbox-btn-0" };
    const a = assessAction(press, ok, EN);
    expect(a).toMatchObject({ risk: "commit", closes: true });
    // The defaults: writes on, logging off not allowed.
    expect(decide(policyFromEnv({}), press, a)).toMatchObject({ run: false, refused: expect.stringContaining("SAP_ALLOW_LOGOFF") });
    expect(decide(policyFromEnv({ SAP_ALLOW_LOGOFF: "on" }), press, a).run).toBe(true);
    // Enter presses that OK.
    const enter = assessAction({ do: "key", key: "Enter" }, undefined, { ...EN, dialogDefault: ok });
    expect(enter).toMatchObject({ risk: "commit", closes: true });
    expect(decide(policyFromEnv({}), { do: "key", key: "Enter" }, enter).run).toBe(false);
    expect(assessAction({ do: "press", id: "c" }, button("Cancel", { ...signOut }), EN)).toMatchObject({ risk: "navigate" });
    expect(assessAction({ do: "press", id: "c" }, button("Cancel", { ...signOut }), EN).closes).toBeUndefined();
  });
  test("review round 2, F7: a sign-out question in a popover ends the logon; the other buttons of a dialog that only offers Sign Out do not", () => {
    const press = { do: "press", id: "x" };
    const ok = button("OK", dialog("Sign Out", "Are you sure you want to sign out?", "sap.m.Popover"));
    expect(assessAction(press, ok, EN)).toMatchObject({ risk: "commit", closes: true });
    const untitled = button("OK", dialog("", "Are you sure you want to sign out?", "sap.m.ResponsivePopover"));
    expect(assessAction(press, untitled, EN)).toMatchObject({ risk: "commit", closes: true });
    // A session timeout offers Sign Out among its buttons: Continue Working keeps the session.
    const timeout = dialog("Session Timeout", "Session Timeout Your session will expire in 2 minutes. Continue Working Sign Out");
    const keep = assessAction(press, button("Continue Working", { buttonType: "Emphasized", ...timeout }), EN);
    expect(keep.risk).toBe("commit");
    expect(keep.closes).toBeUndefined();
    expect(decide(policyFromEnv({}), press, keep).run).toBe(true);
    expect(assessAction(press, button("Sign Out", timeout), EN).closes).toBe(true);
    // A sentence that says it, with a question that does not.
    const about = button("OK", dialog("Confirmation", "Confirmation You are about to sign out. Continue? OK Cancel", "sap.m.MessageBox"));
    expect(assessAction(press, about, EN)).toMatchObject({ risk: "commit", closes: true });
    // The user menu's entries do not end the logon because Sign Out is among them.
    const menu = dialog("", "App Finder Settings Contact Support Sign Out", "sap.m.Popover");
    expect(assessAction(press, { type: "sap.m.StandardListItem", id: "__item3", text: "Contact Support", ...menu }, EN).closes).toBeUndefined();
  });
  test("review round 2, F7: Enter or Space on the focused Sign Out entry, whatever control it is", () => {
    const entry: ControlFacts = { type: "sap.m.StandardListItem", id: "logoutBtn", text: "x" };
    for (const key of ["Enter", "Space"]) {
      const a = assessAction({ do: "key", key }, undefined, { ...EN, focused: entry });
      expect([key, a.risk, a.closes]).toEqual([key, "commit", true]);
      expect(decide(policyFromEnv({}), { do: "key", key }, a).run).toBe(false);
    }
  });
  test("the launchpad's Sign Out entry, by its id, in any language", () => {
    const entry: ControlFacts = { type: "sap.m.StandardListItem", id: "sapUshellUserActionsMenuPopover-9-logoutBtn", text: "サインアウト", dialog: { type: "sap.m.Popover", title: "", text: "" } };
    expect(assessAction({ do: "press", id: entry.id }, entry, { language: "ja" })).toMatchObject({ risk: "commit", closes: true });
    expect(assessAction({ do: "press", id: "logoutBtn" }, { ...entry, id: "logoutBtn" }, { language: "ja" }).closes).toBe(true);
  });
});

describe("Fiori: set, combo and check judged by the control they land on (review S1, S9(a))", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  const save = button("Save", { id: `${V2}activate`, buttonType: "Emphasized", inFooter: true });
  const signOut: ControlFacts = { type: "sap.m.StandardListItem", id: "__item7", text: "Sign Out", ...dialog("", "", "sap.m.Popover") };
  test("combo, set and check on a button are a press of it: refused with writes off", () => {
    for (const d of ["combo", "set", "check"]) {
      const action = normalizeAction({ do: d, id: "activate", ...(d === "set" ? { value: "x" } : {}) });
      const a = assessAction(action, save, EN);
      expect([d, a.risk]).toEqual([d, "commit"]);
      expect(decide(off, action, a)).toMatchObject({ run: false, refused: expect.stringContaining("writes are off") });
    }
  });
  test("combo or check on Sign Out ends the logon, as its press does", () => {
    for (const d of ["combo", "check", "press"]) {
      const action = normalizeAction({ do: d, id: "__item7" });
      const a = assessAction(action, signOut, EN);
      expect([d, a.closes]).toEqual([d, true]);
      expect(decide(policyFromEnv({}), action, a).run).toBe(false);
    }
  });
  test("on fields, rows and in a value help nothing changes", () => {
    expect(assessAction({ do: "combo", id: "s", key: "A" }, { type: "sap.m.Select", id: "s", text: "" }, EN).risk).toBe("navigate");
    expect(assessAction({ do: "combo", id: "s", key: "A" }, { type: "sap.ui.comp.smartfield.SmartField", id: "s", text: "" }, EN).risk).toBe("navigate");
    expect(assessAction({ do: "combo", id: "s", key: "A" }, { type: "sap.m.ActionSelect", id: "s", text: "" }, EN).risk).toBe("navigate");
    expect(assessAction({ do: "check", id: "r" }, { type: "sap.m.ColumnListItem", id: "r", text: "" }, EN).risk).toBe("navigate");
    expect(assessAction({ do: "combo", id: "x", key: "A" }, { type: "sap.m.ComboBox", id: "x", text: "", inValueHelp: true }, EN).risk).toBe("read");
    expect(assessAction({ do: "set", id: "t", value: "1" }, { type: "sap.m.Text", id: "t", text: "" }, EN).risk).toBe("navigate");
    // review round 2: set types into the input of an input list item (a menu entry of a popover by its place);
    // a date range in a filter bar is a filter field.
    expect(assessAction({ do: "set", id: "q", value: "1" }, { type: "sap.m.InputListItem", id: "q", text: "Quantity", ...dialog("", "", "sap.m.ResponsivePopover") }, EN).risk).toBe("navigate");
    expect(assessAction({ do: "combo", id: "d", key: "Today" }, { type: "sap.m.DateRangeSelection", id: "d", text: "", inFilterBar: true }, EN).risk).toBe("read");
  });
  test("set with enter: the Enter after it may press the open dialog's default button", () => {
    const input: ControlFacts = { type: "sap.m.Input", id: "i", text: "" };
    const ctx = { ...EN, dialogDefault: button("Delete", dialog("Delete", "Delete order 4711?")) };
    const enter = normalizeAction({ do: "set", id: "i", value: "x", enter: true });
    const a = assessAction(enter, input, ctx);
    expect(a).toMatchObject({ risk: "commit", reason: expect.stringContaining("set ends with Enter") });
    expect(decide(off, enter, a).run).toBe(false);
    // Without Enter it is typing; a search field always ends with Enter.
    expect(assessAction(normalizeAction({ do: "set", id: "i", value: "x" }), input, ctx).risk).toBe("navigate");
    expect(assessAction(normalizeAction({ do: "set", id: "q", value: "x" }), { type: "sap.m.SearchField", id: "q", text: "" }, ctx).risk).toBe("commit");
    // A subclass of SearchField by another name: the reader's flag says so, as the driver presses Enter there too.
    expect(assessAction(normalizeAction({ do: "set", id: "q", value: "x" }), { type: "z.app.ProductSearch", id: "q", text: "", search: true }, ctx).risk).toBe("commit");
    // Enter on a value help's OK only takes the value.
    expect(assessAction(enter, { ...input, inValueHelp: true }, { ...EN, dialogDefault: button("OK", { inValueHelp: true, ...dialog("Customer") }) }).risk).toBe("read");
    // Enter on the OK of the question whether to sign out ends the logon.
    const out = assessAction(enter, input, { ...EN, dialogDefault: button("OK", { buttonType: "Emphasized", ...dialog("Sign Out", "Are you sure you want to sign out?", "sap.m.MessageBox") }) });
    expect(out).toMatchObject({ risk: "commit", closes: true });
  });
});

describe("Fiori: a question in a language the word table does not cover (review S9(d))", () => {
  test("its OK is a commit when it asks, by a question mark in any script or by the question icon", () => {
    const ok = (title: string, text: string, icon?: string) =>
      assessControl(button("OK", { buttonType: "Emphasized", dialog: { type: "sap.m.MessageBox", title, text, buttons: ["OK"], ...(icon ? { icon } : {}) } }), { language: "ja" });
    expect(ok("確認", "この注文を削除しますか？")).toMatchObject({ risk: "commit", rule: "confirms a question" });
    expect(ok("Confirmación", "¿Asignar el pedido 4711")).toMatchObject({ risk: "commit", rule: "confirms a question" });
    expect(ok("確認", "この注文を削除しますか", "sys-help-2")).toMatchObject({ risk: "commit", rule: "confirms a question" });
    // A message that only informs: its OK closes it.
    expect(ok("情報", "完了", "information")).toMatchObject({ risk: "navigate", rule: "agrees to a dialog" });
    // Greek writes the question mark as ";" (and U+037E); Armenian and Ethiopic have their own.
    const greek = button("OK", { dialog: { type: "sap.m.MessageBox", title: "Ανάθεση", text: "Ανάθεση παραγγελίας 4711;" } });
    expect(assessControl(greek, { language: "el" })).toMatchObject({ risk: "commit", rule: "confirms a question" });
    expect(assessControl(button("OK", { dialog: { type: "sap.m.MessageBox", title: "x", text: "Ανάθεση παραγγελίας 4711;" } }), { language: "el" }).risk).toBe("commit");
    expect(assessControl(button("OK", { dialog: { type: "sap.m.MessageBox", title: "x", text: "ትዕዛዝ 4711 ይመደብ፧" } }), { language: "am" }).risk).toBe("commit");
  });
  test("review round 2: Enter on the OK of a question in a popover is a commit", () => {
    const dialogDefault = button("OK", dialog("Question", "Assign order 4711 to supplier 100?", "sap.m.Popover"));
    const a = assessAction({ do: "key", key: "Enter" }, undefined, { ...EN, dialogDefault });
    expect(a.risk).toBe("commit");
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), { do: "key", key: "Enter" }, a).run).toBe(false);
  });
});

describe("review round 3: what is not known to be safe is a commit", () => {
  const offPolicy = policyFromEnv({ SAP_WRITE: "off" });
  const defaults = policyFromEnv({});
  const P = normalizeAction({ do: "press", id: "x" });
  const runsOff = (f: ControlFacts, ctx = EN) => decide(offPolicy, P, assessAction(P, f, ctx)).run;
  const runsByDefault = (f: ControlFacts, ctx = EN) => decide(defaults, P, assessAction(P, f, ctx)).run;
  const box = (title: string, text: string, more: Partial<NonNullable<ControlFacts["dialog"]>> = {}, type = "sap.m.Dialog") => ({ dialog: { type, title, text, ...more } });

  test("FR3: OK, Continue or Yes of a dialog that does not say it asks is a commit, in any language", () => {
    const cases: [string, ControlFacts, { language: string }][] = [
      ["ja か。", button("OK", { buttonType: "Emphasized", ...box("確認", "確認 受注 4711 を削除しますか。 OK キャンセル") }), { language: "ja-JP" }],
      ["ja warning box", button("OK", box("警告", "受注 4711 を削除しますか。", { icon: "alert", buttons: ["OK", "キャンセル"] }, "sap.m.MessageBox")), { language: "ja-JP" }],
      ["ja ? then text", button("OK", box("確認", "削除しますか?よろしいですか。")), { language: "ja-JP" }],
      ["zh ? then text", button("OK", box("确认", "将删除订单 4711。是否继续?请确认。")), { language: "zh-CN" }],
      ["th no mark", button("OK", box("ยืนยัน", "ต้องการลบใบสั่งขาย 4711 หรือไม่")), { language: "th-TH" }],
      ["double question mark", button("OK", box("Confirmation", "Assign order 4711 to supplier 100⁇")), EN],
      ["small question mark", button("OK", box("Confirmation", "Assign order 4711 to supplier 100﹖")), EN],
      ["statement", button("OK", box("Assignment", "Order 4711 will be assigned to supplier 100.")), EN],
      ["Continue of a statement", button("Continue", box("Transfer", "The stock will be transferred to plant 1010.")), EN],
      ["Yes, plain", button("Yes", box("Confirmation", "Assign order 4711 to supplier 100? Yes No")), EN],
      ["information box with two buttons", button("OK", box("Information", "Order 4711 will be assigned.", { icon: "information", buttons: ["OK", "Cancel"] }, "sap.m.MessageBox")), EN],
      ["a subclass of a dialog", button("OK", box("Confirm", "Order 4711 will be assigned.", {}, "z.app.ConfirmDialog")), EN],
      ["a question the reader cut out", button("OK", box("Confirmation", "The following orders … PO 4500010 Supplier ACME OK Cancel", { asks: true }, "sap.m.Popover")), EN],
      ["leave and assign", button("OK", box("Leave Page", "Leave the page and assign the order to supplier 100? Unsaved changes will be lost.")), EN],
      // review round 3, verifier: a popover is judged as a dialog (a responsive popover is one on a phone).
      ["popover statement", button("OK", box("", "Order 4711 is blocked.", {}, "sap.m.Popover")), EN],
      ["leave, with a handler that submits", button("OK", { handlers: ["onSubmitAndLeave"], ...box("Leave Page", "Leave Page Do you want to leave this page? Your entries will be lost. OK Cancel") }), EN],
    ];
    for (const [name, f, ctx] of cases) expect([name, assessControl(f, ctx).risk, runsOff(f, ctx)]).toEqual([name, "commit", false]);
  });
  test("FR3: OK of a dialog known to be safe still only closes or takes the value", () => {
    const safe: [string, ControlFacts][] = [
      ["one-button information", button("OK", box("Information", "Order 4711 was assigned.", { icon: "information", buttons: ["OK"] }, "sap.m.MessageBox"))],
      ["one-button success", button("OK", box("Success", "Saved.", { icon: "sys-enter-2", buttons: ["OK"] }, "sap.m.MessageBox"))],
      ["one-button error, by its state", button("OK", box("Error", "Order 4711 is locked by JDOE.", { icon: "error", buttons: ["OK"] }))],
      ["value help", button("OK", { inValueHelp: true, ...box("Customer", "Items (3)") })],
      ["sort dialog", button("OK", box("Sort", "Sort By Order Ascending"))],
    ];
    for (const [name, f] of safe) expect([name, assessControl(f, EN).risk]).toEqual([name, "navigate"]);
    // Enter on an OK of a dialog that is not known to be safe is a commit too.
    const enter = normalizeAction({ do: "key", key: "Enter" });
    const a = assessAction(enter, undefined, { ...EN, dialogDefault: button("OK", { buttonType: "Emphasized", ...box("確認", "受注 4711 は削除されます。") }) });
    expect(decide(offPolicy, enter, a).run).toBe(false);
  });

  test("FR4: a link's press handler moves only when its words are known to move", () => {
    const link = (text: string, h: string, more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Link", id: `__l${h}`, text, handlers: [h], ...more });
    const links: [string, string][] = [
      ["Undo", "onUndoLinkPress"],
      ["Retry", "onRetryLinkPress"],
      ["Pay", "onPayLinkPress"],
      ["Acknowledge", "onAcknowledgeLinkPress"],
      ["Dismiss", "onDismissLinkPress"],
      ["Revoke", "onRevokeLinkPress"],
      ["Split", "onSplitLinkPress"],
      ["Pay Invoice", "handleLinkPress"],
      ["Undo Posting", "onLinkPressed"],
      ["Retry", "onPressLink"],
      ["Acme Corp", "onLinkPress"],
    ];
    for (const [t, h] of links)
      expect([h, t, assessControl(link(t, h), EN).risk, runsOff(link(t, h))]).toEqual([h, t, "commit", false]);
    expect(assessControl(link("Undo", "onUndoLinkPress", { href: "#App-display" }), EN).risk).toBe("commit");
    expect(assessControl({ type: "sap.m.ObjectIdentifier", id: "oi", text: "4711", handlers: ["onRetryLinkPress"] }, EN).risk).toBe("commit");
    // Known to move: by its words, or a generic press on a link that shows a value; safe text is safe as on a button.
    for (const f of [link("4711", "onDetailLinkPress"), link("Draft", "onDraftLinkPressed"), link("4500001234/10", "onLinkPress"), link("Show Details", "onLinkPress"), link("4711", "onNavToDetail")])
      expect([f.handlers, assessControl(f, EN).risk]).toEqual([f.handlers, "navigate"]);
  });

  test("FR5: Close with what a parenthesis adds acts on it; only a shortcut is left out", () => {
    expect(assessControl(button("Close (Posting Period)"), EN).risk).toBe("commit");
    expect(assessControl(button("Close Window (Period 12)"), EN).risk).toBe("commit");
    expect(assessControl(button("Periodenbereich schließen"), { language: "de-DE" }).risk).toBe("commit");
    expect(assessControl(button("Close (Esc)"), EN).risk).toBe("navigate");
    expect(assessControl(button("Close Window (Shift+F3)"), EN).risk).toBe("navigate");
    expect(assessControl(button("Kopfbereich schließen"), { language: "de-DE" }).risk).toBe("navigate");
    expect(assessControl(button("Seitenbereich schließen"), { language: "de-DE" }).risk).toBe("navigate");
  });

  test("FR6: what signs out is refused under the defaults, however it says so", () => {
    const signOut: [string, ControlFacts][] = [
      ["OK, question without its mark", button("OK", box("Confirmation", "Do you really want to sign out OK Cancel", { buttons: ["OK", "Cancel"] }))],
      ["list entry in a dialog", { type: "sap.m.StandardListItem", id: "z--menu-item3", text: "Sign Out", ...box("Me", "", {}, "sap.m.Dialog") }],
      ["list entry in a responsive popover", { type: "sap.m.StandardListItem", id: "z--menu-item3", text: "Sign Out", ...box("", "", {}, "sap.m.ResponsivePopover") }],
      ["link to the logoff service", { type: "sap.m.Link", id: "z--exit", text: "Exit", href: "/sap/public/bc/icf/logoff" }],
      ["link with a logoff session command", { type: "sap.m.Link", id: "z--exit", text: "Exit", href: "https://h/sap/bc/ui2/flp?sap-sessioncmd=logoff" }],
      ["link with an escaped logoff session command", { type: "sap.m.Link", id: "z--exit", text: "Exit", href: "https://h/sap/bc/ui2/flp?sap-sessioncmd%3Dlogoff" }],
      ["handler onLogout", button("Exit", { handlers: ["onLogout"] })],
      ["handler onSignOut", button("Leave", { handlers: ["onSignOut"] })],
      ["handler onLogoff", { type: "sap.ui.core.Icon", id: "z--i", text: "", icon: "log", handlers: ["onLogoff"] }],
    ];
    for (const [name, f] of signOut) {
      const a = assessAction(P, f, EN);
      expect([name, a.risk, a.closes, runsByDefault(f)]).toEqual([name, "commit", true, false]);
    }
    // The labels of a session timeout's buttons say nothing of Continue Working.
    const keep = button("Continue Working", { buttonType: "Emphasized", ...box("Session Timeout", "Session Timeout Your session will expire in 2 minutes. Continue Working Sign Out", { buttons: ["Continue Working", "Sign Out"] }) });
    expect(assessAction(P, keep, EN).closes).toBeUndefined();
  });

  test("FR8: a control with press handlers is pressed, whatever its class is named", () => {
    const combo = normalizeAction({ do: "combo", id: "s", key: "x" });
    const approve: ControlFacts = { type: "z.app.ApproveSelect", id: "s", text: "Approve", handlers: ["onApprove"] };
    expect(assessAction(combo, approve, EN).risk).toBe("commit");
    expect(decide(offPolicy, combo, assessAction(combo, approve, EN)).run).toBe(false);
    // A custom class with no field in its inheritance, named like one, is not a field either.
    expect(assessAction(normalizeAction({ do: "set", id: "s", value: "x" }), { type: "z.app.ApproveSelect", id: "s", text: "Approve" }, EN).risk).toBe("navigate");
    expect(assessAction(combo, { type: "z.app.ApproveSelect", id: "s", text: "Approve" }, EN).risk).toBe("navigate");
    // A field by its inheritance (the reader's flag), and SAPUI5's own fields, stay fields.
    expect(assessAction(combo, { type: "z.app.UnitPicker", id: "s", text: "", field: true }, EN).risk).toBe("navigate");
    expect(assessAction(combo, { type: "sap.m.Select", id: "s", text: "" }, EN).risk).toBe("navigate");
  });

  test("FR2: Enter in a field runs its submit handler: a commit unless it only searches", () => {
    const scan: ControlFacts = { type: "sap.m.Input", id: "scan", text: "", field: true, enterHandlers: ["onPostGoodsReceipt"] };
    const set = normalizeAction({ do: "set", id: "scan", value: "4711", enter: true });
    const key = normalizeAction({ do: "key", key: "Enter" });
    for (const [act, a] of [
      [set, assessAction(set, scan, EN)],
      [key, assessAction(key, undefined, { ...EN, focused: scan })],
    ] as const)
      expect([a.risk, decide(offPolicy, act, a).run]).toEqual(["commit", false]);
    // Without Enter it is typing; generic names are not known to only search.
    expect(assessAction(normalizeAction({ do: "set", id: "scan", value: "4711" }), scan, EN).risk).toBe("navigate");
    expect(assessAction(key, undefined, { ...EN, focused: { ...scan, enterHandlers: ["onSubmit"] } }).risk).toBe("commit");
    for (const h of ["onSearch", "handleSearch", "onSearchLiveChange", "onSearchFieldSubmit", "_onBasicSearch"]) expect([h, assessAction(key, undefined, { ...EN, focused: { ...scan, enterHandlers: [h] } }).risk]).toEqual([h, "navigate"]);
    expect(assessAction(normalizeAction({ do: "set", id: "q", value: "x" }), { type: "sap.m.SearchField", id: "q", text: "", search: true, enterHandlers: ["onSearch"] }, EN).risk).toBe("navigate");
    expect(assessAction(normalizeAction({ do: "set", id: "q", value: "x" }), { type: "sap.m.SearchField", id: "q", text: "", search: true, enterHandlers: ["onSearchAndPost"] }, EN).risk).toBe("commit");
  });

  test("FR1: Enter is judged against what every frame says, when they say different things", () => {
    const key = normalizeAction({ do: "key", key: "Enter" });
    const del = button("Delete", { buttonType: "Emphasized", ...box("Item", "Item") });
    expect(assessAction(key, undefined, { ...EN, alsoDefaults: [del] }).risk).toBe("commit");
    expect(assessAction(key, undefined, { ...EN, focused: { type: "sap.m.Input", id: "i", text: "" }, alsoFocused: [button("Assign")] }).risk).toBe("commit");
    // Delete in a field of one frame while another frame has a button focused: not known to stay in the field.
    const delKey = normalizeAction({ do: "key", key: "Delete" });
    expect(assessAction(delKey, undefined, { ...EN, focused: { type: "sap.m.Input", id: "i", text: "" }, alsoFocused: [button("Assign")] }).risk).toBe("commit");
    expect(assessAction(delKey, undefined, { ...EN, focused: { type: "sap.m.Input", id: "i", text: "" } }).risk).toBe("navigate");
  });
});

describe("review round 3, verifier: allow lists that fail closed", () => {
  const offPolicy = policyFromEnv({ SAP_WRITE: "off" });
  const defaults = policyFromEnv({});
  const P = normalizeAction({ do: "press", id: "x" });
  const ENTER = normalizeAction({ do: "key", key: "Enter" });
  const box = (title: string, text: string, more: Partial<NonNullable<ControlFacts["dialog"]>> = {}, type = "sap.m.Dialog") => ({ dialog: { type, title, text, ...more } });
  const link = (text: string, handlers: string[], more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Link", id: "z--l", text, handlers, ...more });
  const offRuns = (act: ReturnType<typeof normalizeAction>, f: ControlFacts | undefined, ctx: object = EN) => decide(offPolicy, act, assessAction(act, f, ctx)).run;

  test("a link whose press handler has no name is judged by its text", () => {
    for (const t of ["Retry", "Undo", "Acknowledge", "Pay Invoice"]) expect([t, assessControl(link(t, ["(anonymous)"]), EN).risk, offRuns(P, link(t, ["(anonymous)"]))]).toEqual([t, "commit", false]);
    expect(assessControl(link("4711", ["(anonymous)"]), EN).risk).toBe("navigate");
    // No handler at all: a link without an address does nothing.
    expect(assessControl(link("Sold-To Party 4711", []), EN).risk).toBe("navigate");
  });

  test("a link-press handler named only for its object or nothing is generic; one named for its destination moves", () => {
    for (const h of ["onItemLinkPress", "onEventLinkPress", "onFieldLinkPress", "onDataLinkPress", "onButtonLinkPress", "onMoreLinkPress", "onRelatedLinkPress", "onPopupLinkPress", "onClickLinkPress"])
      for (const t of ["Undo Posting", "Pay Invoice", "Retry"]) expect([h, t, assessControl(link(t, [h]), EN).risk]).toEqual([h, t, "commit"]);
    expect(assessControl(link("4711", ["onItemLinkPress"]), EN).risk).toBe("navigate");
    expect(assessControl(link("4711", ["onRetryLinkPress"]), EN).risk).toBe("commit");
    expect(assessControl(link("Pay Invoice", ["onDetailLinkPress"]), EN).risk).toBe("navigate");
    // "Posting" is a commit word (follow-up of #126): the text decides before the handler's name.
    expect(assessControl(link("Undo Posting", ["onDetailLinkPress"]), EN).risk).toBe("commit");
    // A sign is no value: "+1" may vote or add.
    expect(assessControl(link("+1", ["onLinkPress"]), EN).risk).toBe("commit");
    // The cost, accepted: a link named for its object, on a name, is refused with writes off.
    expect(assessControl(link("Acme Corp", ["onProductLinkPress"]), EN).risk).toBe("commit");
    // A smart link's own handler opens its popover of targets, on any text.
    expect(assessControl({ type: "sap.ui.comp.navpopover.SmartLink", id: "sl", text: "Acme Corp", handlers: ["_linkPressed"] }, EN).risk).toBe("navigate");
  });

  test("Enter in a field: submit is strict, search is a search unless named for writing, change runs on every set", () => {
    const input = (more: Partial<ControlFacts>): ControlFacts => ({ type: "sap.m.Input", id: "i", text: "", field: true, ...more });
    const setEnter = normalizeAction({ do: "set", id: "i", value: "x", enter: true });
    const set = normalizeAction({ do: "set", id: "i", value: "x" });
    // A submit handler with no name, as ".onPostGoodsReceipt($event)" gives one.
    expect(assessAction(setEnter, input({ enterHandlers: ["(anonymous)"] }), EN).risk).toBe("commit");
    expect(assessAction(ENTER, undefined, { ...EN, focused: input({ enterHandlers: ["(anonymous)"] }) }).risk).toBe("commit");
    for (const h of ["onFilterInvoices", "onSearchProducts", "onSearchOrders", "onFilterList"]) expect([h, assessAction(setEnter, input({ enterHandlers: [h] }), EN).risk]).toEqual([h, "navigate"]);
    for (const h of ["onPostGoodsReceipt", "onSubmit", "onSearchAndPost", "onFilterAndAssign"]) expect([h, assessAction(setEnter, input({ enterHandlers: [h] }), EN).risk]).toEqual([h, "commit"]);
    // In a filter bar Enter searches, whatever the field's own handler is called, unless it says it writes.
    expect(assessAction(ENTER, undefined, { ...EN, focused: input({ enterHandlers: ["_onSubmit"], inFilterBar: true }) }).risk).toBe("navigate");
    // A search field's search: a search, named or not, unless its name says it writes.
    const sf = (h: string): ControlFacts => ({ type: "sap.m.SearchField", id: "q", text: "", search: true, field: true, searchHandlers: [h] });
    for (const h of ["onFilterInvoices", "onSearchProducts", "(anonymous)"]) expect([h, assessAction(set, sf(h), EN).risk]).toEqual([h, "navigate"]);
    expect(assessAction(set, sf("onSearchAndPost"), EN).risk).toBe("commit");
    // change fires on Enter and on Tab: on every set; select on a tick; a name that writes is a commit.
    expect(assessAction(set, input({ changeHandlers: ["onPostGoodsReceipt"] }), EN).risk).toBe("commit");
    expect(assessAction(setEnter, input({ changeHandlers: ["onPostGoodsReceipt"] }), EN).risk).toBe("commit");
    expect(assessAction(set, input({ changeHandlers: ["(anonymous)", "onQuantityChange", "onPostalCodeChange"] }), EN).risk).toBe("navigate");
    expect(assessAction(normalizeAction({ do: "combo", id: "s", key: "A" }), { type: "z.app.ApproveSelect", id: "s", text: "", field: true, changeHandlers: ["onApprove"] }, EN).risk).toBe("commit");
    expect(assessAction(normalizeAction({ do: "check", id: "c" }), { type: "sap.m.CheckBox", id: "c", text: "Released", field: true, changeHandlers: ["onRelease"] }, EN).risk).toBe("commit");
  });

  test("a popover is judged as a dialog: OK, Continue or its emphasized button is a commit unless it is known to be safe", () => {
    const ja = { language: "ja-JP" };
    const cases: [string, ControlFacts, object][] = [
      ["ja か。", button("OK", box("", "受注 4711 を削除しますか。", {}, "sap.m.Popover")), ja],
      ["th", button("OK", box("", "ต้องการลบใบสั่งขาย 4711 หรือไม่", {}, "sap.m.Popover")), { language: "th-TH" }],
      ["⁇", button("OK", box("", "Assign order 4711 to supplier 100⁇", {}, "sap.m.Popover")), EN],
      ["emphasized, statement", button("Proceed", { buttonType: "Emphasized", ...box("", "Order 4711 will be assigned to supplier 100.", {}, "sap.m.ResponsivePopover") }), EN],
      ["Go of a question dialog", button("Go", box("Transfer", "Transfer 20 items to plant 1010?", { buttons: ["Go", "Cancel"] })), EN],
      ["Next of a statement dialog", button("Next", box("Delete", "Order 4711 will be removed from the plan.", { buttons: ["Next", "Cancel"] })), EN],
    ];
    for (const [name, f, ctx] of cases) expect([name, assessControl(f, ctx).risk, offRuns(P, f, ctx)]).toEqual([name, "commit", false]);
    const dialogDefault = button("OK", box("", "受注 4711 を削除しますか。", {}, "sap.m.ResponsivePopover"));
    expect(offRuns(ENTER, undefined, { ...ja, dialogDefault })).toBe(false);
    // Cancel declines; the refusal says how to close it.
    expect(assessControl(button("Cancel", box("Transfer", "Transfer 20 items to plant 1010?", { buttons: ["Go", "Cancel"] })), EN).risk).toBe("navigate");
    expect(assessControl(cases[0]![1], ja).reason).toContain("key Escape");
  });

  test("a leave dialog's OK is navigation only when every word of it is about leaving", () => {
    const cases: [string, ControlFacts][] = [
      ["forwards", button("OK", box("Leave Page", "Leaving this page forwards the task to your manager. Your entries will be lost."))],
      ["reassigned", button("Yes", box("Leave Page", "Your entries will be lost when you leave. The task will be reassigned to JDOE."))],
      ["comma", button("OK", box("Leave Page", "Leave the page, transfer the stock to plant 1010? Your entries will be lost."))],
      ["as well as", button("OK", box("Leave Page", "Leave the page as well as transfer stock? Your entries will be lost."))],
      ["handler", button("OK", { handlers: ["onLeaveTransfer"], ...box("Leave Page", "Leave the page? Your entries will be lost.") })],
      ["Leave Page with its own handler", button("Leave Page", { handlers: ["onTransferStock"], ...box("Leave Page", "Your entries will be lost.") })],
    ];
    for (const [name, f] of cases) expect([name, assessControl(f, EN).risk]).toEqual([name, "commit"]);
    // A MessageBox's own buttons have handlers with no name; a handler named for leaving leaves.
    expect(assessControl(button("OK", { handlers: ["(anonymous)"], ...box("Warning", "Warning Leave this page? Your entries will be lost. OK Cancel", {}, "sap.m.MessageBox") }), EN).risk).toBe("navigate");
    expect(assessControl(button("Leave Page", { handlers: ["onLeavePage"], ...box("Leave Page", "Your entries will be lost.") }), EN).risk).toBe("navigate");
  });

  test("a logoff address as the browser sends it, and a sign-out a popover states", () => {
    for (const href of [
      "/sap/public//bc/icf/logoff",
      "/sap/public/bc/./icf/logoff",
      "/sap/public/bc/x/../icf/logoff",
      "../../public/bc/icf/logoff",
      "/sap/public/bc/icf\\logoff",
      "/sap/public/bc/icf/log\toff",
      "/sap/bc/ui2/logoff",
      "#Shell-logoff",
    ]) {
      const a = assessAction(P, { type: "sap.m.Link", id: "z--exit", text: "Exit", href }, EN);
      expect([href, a.risk, a.closes]).toEqual([href, "commit", true]);
    }
    expect(assessAction(P, { type: "sap.m.Link", id: "z--l", text: "Supplier", href: "https://supplier.example/100" }, EN).closes).toBeUndefined();
    // "You will be signed out" needs "signed out" in endsLogon (guard/words.ts).
    for (const text of ["You are about to sign out.", "You are about to sign out"]) {
      const ok = button("OK", box("", text, { buttons: ["OK"] }, "sap.m.Popover"));
      expect(assessAction(P, ok, EN)).toMatchObject({ risk: "commit", closes: true });
      expect(decide(defaults, ENTER, assessAction(ENTER, undefined, { ...EN, dialogDefault: ok })).run).toBe(false);
    }
  });

  test("entries of a plain dialog's list are pressed as buttons; those of a dialog that picks are rows", () => {
    for (const t of ["Delete", "Approve"]) expect(assessControl({ type: "sap.m.StandardListItem", id: "z--it", text: t, ...box("Actions", "") }, EN).risk).toBe("commit");
    expect(assessControl({ type: "sap.m.StandardListItem", id: "z--it", text: "Approve", ...box("Select Supplier", "", { kind: "sap.m.SelectDialog" }) }, EN).risk).toBe("navigate");
    expect(assessControl({ type: "sap.m.StandardListItem", id: "z--it", text: "Order", ...box("", "", { kind: "sap.m.ViewSettingsDialog" }) }, EN).risk).toBe("navigate");
  });

  test("Close beside a Cancel or No is judged as the dialog's OK; its Cancel or No still declines", () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const press = normalizeAction({ do: "press", id: "z--b" });
    const ruled = (f: ControlFacts, ctx = EN): [string, boolean] => {
      const a = assessAction(press, f, ctx);
      return [a.risk, decide(off, press, a).run];
    };
    const REFUSED: [string, boolean] = ["commit", false];
    const RUNS: [string, boolean] = ["navigate", true];
    const order = (buttons: string[], more: Partial<NonNullable<ControlFacts["dialog"]>> = {}, type?: string) => box("Close Order", "Close order 4711? It can no longer be changed.", { buttons, ...more }, type);
    // Both ways, in every language of the word table, whatever the button's type.
    for (const [close, cancel, language] of [
      ["Close", "Cancel", "en-US"],
      ["Close", "No", "en-US"],
      ["Exit", "Cancel", "en-US"],
      ["Schließen", "Abbrechen", "de-DE"],
      ["Beenden", "Nein", "de-DE"],
      ["Fermer", "Annuler", "fr-FR"],
      ["Fermer", "Non", "fr-FR"],
      ["Cerrar", "Cancelar", "es-ES"],
      ["Cerrar", "No", "es-ES"],
      ["Close", "Abbrechen", "en-US"],
    ] as const)
      for (const buttonType of ["Default", "Emphasized"])
        for (const buttons of [[close, cancel], [cancel, close], ["Details", close, cancel]]) {
          expect([close, buttons, buttonType, ruled(button(close, { buttonType, ...order(buttons) }), { language })]).toEqual([close, buttons, buttonType, REFUSED]);
          expect([cancel, buttons, buttonType, ruled(button(cancel, { buttonType, ...order(buttons) }), { language })]).toEqual([cancel, buttons, buttonType, RUNS]);
        }
    // A message box, a popover, a dialog that states instead of asking, a handler named for it, and an id an app gave it.
    const both = ["Close", "Cancel"];
    for (const f of [
      button("Close", order(both, { icon: "question-mark" }, "sap.m.MessageBox")),
      button("Close", order(both, {}, "sap.m.Popover")),
      button("Close", box("Order 4711", "The order will be completed.", { buttons: both })),
      button("Close", { handlers: ["onConfirmClose"], ...order(both, { asks: true }) }),
      button("Close", { id: "app--close", ...order(both) }),
      button("Close", { id: "app--back", handlers: ["onConfirmClose"], ...order(both) }),
      // Buttons in the content, wherever the Cancel is among them.
      ...[["Close", "Cancel"], ["No", "Close"], ["Cancel", "Details", "Close"], ["Close", "Cancel", "Help"], ["Close", "Cancel (Esc)"], ["Close", "Keep Open"]].flatMap((contentButtons) =>
        ["sap.m.Popover", "sap.m.Dialog"].map((type) => button("Close", box("", `Close order 4711? ${contentButtons.join(" ")}`, { contentButtons }, type))),
      ),
    ])
      expect([f.id, f.dialog?.type, ruled(f)]).toEqual([f.id, f.dialog?.type, REFUSED]);
    expect(ruled(button("Cancel", { id: "app--cancel", ...order(both) }))).toEqual(RUNS);
    // Language the word table does not cover: an app's own "--close" does not decide there either.
    expect(ruled(button("Chiudi", { id: "app--close", ...order(["Chiudi", "Annulla"]) }), { language: "it-IT" })).toEqual(REFUSED);
    expect(ruled(button("Annulla", { id: "app--cancel", ...order(["Chiudi", "Annulla"]) }), { language: "it-IT" })).toEqual(RUNS);
    // Enter presses the emphasized Close; the refusal names the way out.
    const enter = normalizeAction({ do: "key", key: "Enter" });
    const asked = button("Close", { buttonType: "Emphasized", ...order(both) });
    expect(decide(off, enter, assessAction(enter, undefined, { ...EN, dialogDefault: asked })).run).toBe(false);
    expect(assessControl(asked, EN).reason).toContain("press its Cancel or No, or key Escape");

    // A No in more words, a label that says what is not done, one that keeps it open: Close acts; those are not made safe by it.
    for (const [close, no, language] of [
      ...["No, keep open", "No, thanks", "No (N)", "Do not close", "Don't close", "Don’t close", "Not now", "Keep Open", "Keep order open", "Leave Open", "Stay", "Cancel (Esc)", "Cancel Esc"].map((x) => ["Close", x, "en-US"]),
      ...["Nein, nicht schließen", "Nicht schließen", "Auftrag nicht schließen", "Offen lassen", "Beibehalten"].map((x) => ["Schließen", x, "de-DE"]),
      ...["Non, laisser ouvert", "Ne pas fermer", "Laisser ouvert", "Garder ouvert"].map((x) => ["Fermer", x, "fr-FR"]),
      ...["No, mantener abierto", "No cerrar", "Dejar abierto", "Mantener abierto"].map((x) => ["Cerrar", x, "es-ES"]),
    ] as [string, string, string][]) {
      for (const buttonType of ["Default", "Emphasized"]) expect([no, ruled(button(close, { buttonType, ...order([close, no], { icon: "question-mark" }, "sap.m.MessageBox") }), { language })]).toEqual([no, REFUSED]);
      expect([no, ruled(button(close, order([close])), { language })]).toEqual([no, RUNS]);
    }
    for (const other of ["Notes", "Next", "Open Order", "Offene Posten", "Details", "Cancel Order", "Keeper"]) expect([other, ruled(button("Close", box("Details", "Order 4711", { buttons: [other, "Close"] })))]).toEqual([other, RUNS]);

    // Close still declines or only closes: the only button, no Cancel or No beside it (or none shown), a value help,
    // a settings dialog, no dialog at all.
    for (const [name, f] of [
      ["only button", button("Close", { buttonType: "Emphasized", ...box("Error", "Order 4711 is locked.", { icon: "error", buttons: ["Close"] }, "sap.m.MessageBox") })],
      ["only button of a warning", button("Close", { buttonType: "Emphasized", ...box("Warning", "Order 4711 is locked.", { icon: "alert", buttons: ["Close"] }, "sap.m.MessageBox") })],
      ["beside a harmless button", button("Close", box("Details", "Order 4711", { buttons: ["Show Log", "Close"] }))],
      ["beside a Save", button("Close", box("Note", "Order 4711", { buttons: ["Save", "Close"] }))],
      ["a Cancel that is not shown", button("Close", box("Note", "Order 4711 Close", { buttons: ["Save", "Cancel", "Close"], hidden: [0, 1] }))],
      ["value help", button("Close", { inValueHelp: true, ...box("Customer", "Items (3)", { buttons: both }) })],
      ["view settings by class", button("Close", box("", "", { buttons: both, kind: "sap.m.ViewSettingsDialog" }))],
      ["settings by title", button("Close", { buttonType: "Emphasized", ...box("Columns", "Columns Close Cancel", { buttons: both }) })],
      ["popover without a Cancel", button("Close", box("", "Order 4711 is blocked. Close", { buttonCount: 1, contentButtons: ["Close"] }, "sap.m.Popover"))],
      ["popover with a value No before its only button", button("Close", box("Order 4711", "Order 4711 Blocked No Close", { buttonCount: 1, contentButtons: ["Close"] }, "sap.m.Popover"))],
      ["popover that shows a value Cancel", button("Close", box("Order 4711", "Order 4711 Status Cancel Details Close", { buttonCount: 2, contentButtons: ["Details", "Close"] }, "sap.m.Popover"))],
      ["a Close that is no button of the dialog's own", button("Close", box("Items", "Items", { buttons: ["OK", "Cancel"] }))],
      ["no dialog", button("Close", { id: "app--close" })],
    ] as [string, ControlFacts][])
      expect([name, decide(off, press, assessAction(press, f, EN)).run]).toEqual([name, true]);
    // Leaving a page with unsaved input: as its OK, only where the dialog says nothing else.
    const leave = (text: string, more: Partial<ControlFacts> = {}) => ruled(button("Close", { ...more, ...box("Warning", `Warning ${text} Close Cancel`, { buttons: both }) }));
    expect(leave("Your entries will be lost when you leave this page.")).toEqual(RUNS);
    expect(ruled(button("Close", box("Warning", "Warning Your entries will be lost when you leave this page. Close Cancel", { contentButtons: both })))).toEqual(RUNS);
    expect(leave("Your entries will be lost when you leave this page. The task will be reassigned.")).toEqual(REFUSED);
    expect(leave("Your entries will be lost when you leave this page.", { handlers: ["onTransferStock"] })).toEqual(REFUSED);
  });

  test("dialogs known to be safe: a one-button message box, a settings dialog by its class or title", () => {
    expect(assessControl(button("OK", box("Alert", "Order 4711 is locked.", { buttons: ["OK"] }, "sap.m.MessageBox")), EN).risk).toBe("navigate");
    for (const t of ["View Settings", "Select Columns", "Columns", "Group", "Define Conditions", "Table Settings", "Personalization"])
      expect([t, assessControl(button("OK", { buttonType: "Emphasized", ...box(t, `${t} OK Cancel`, { buttons: ["OK", "Cancel"] }) }), EN).risk]).toEqual([t, "navigate"]);
    const vsd = box("", "", { buttons: ["OK", "Cancel"], kind: "sap.m.ViewSettingsDialog" });
    expect(assessControl(button("OK", vsd), EN).risk).toBe("navigate");
    expect(assessControl(button("Reset", vsd), EN).risk).toBe("navigate");
    // A settings title over a text that says more is the app's own wording: its OK is not known to be safe.
    for (const [t, text] of [
      ["Select Date", "New delivery date for order 4711 15.12.2026 OK Cancel"],
      ["Group", "Create collective invoice 4711 from 20 invoices? OK Cancel"],
      ["About", "Assign order 4711 to supplier 100? OK Cancel"],
      ["Filter", "Delete the 20 filtered items? OK Cancel"],
    ]) {
      const a = assessControl(button("OK", box(t!, text!, { buttons: ["OK", "Cancel"] })), EN);
      expect([t, a.risk, decide(policyFromEnv({ SAP_WRITE: "off" }), normalizeAction({ do: "press", id: "z--b" }), a).run]).toEqual([t, "commit", false]);
    }
    // A warning with one button may still act on its OK; an untitled settings dialog not known by its class is not safe.
    expect(assessControl(button("OK", box("Warning", "Order 4711 will be released.", { icon: "alert", buttons: ["OK"] }, "sap.m.MessageBox")), EN).risk).toBe("commit");
  });

  test("German view parts that end in -bereich", () => {
    for (const t of ["Navigationsbereich schließen", "Filterbereich schließen"]) expect([t, assessControl(button(t), { language: "de-DE" }).risk]).toEqual([t, "navigate"]);
  });

  test("a key whose frame did not answer is not known to land somewhere safe", () => {
    for (const key of ["Enter", "Space", "Delete"]) {
      const act = normalizeAction({ do: "key", key });
      expect([key, assessAction(act, undefined, { ...EN, focused: { type: "sap.m.Input", id: "i", text: "" }, unanswered: 1 }).risk]).toEqual([key, "commit"]);
    }
    expect(assessAction(normalizeAction({ do: "key", key: "Tab" }), undefined, { ...EN, unanswered: 1 }).risk).toBe("read");
  });
});

describe("Fiori: the focus in a Web Dynpro frame (a frame this server does not read)", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  test("every key but Tab and Shift+Tab is refused under writes off", () => {
    // Live 2026-12-06 (a freight order in the launchpad): Enter and F8 reached SAP, Escape fires a dialog's Close, the
    // arrows choose in a dropdown or a radio group with a round trip.
    for (const key of ["Enter", "Space", "Delete", "Backspace", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "PageDown", "Home", "End", "F4", 0, 12]) {
      const a = assessAction({ do: "key", key }, undefined, { unreadFocus: true });
      expect([key, a.risk]).toEqual([key, "commit"]);
      expect(a.reason).toContain("a frame this server does not read");
      expect([key, decide(off, normalizeAction({ do: "key", key }), a).run]).toEqual([key, false]);
    }
    for (const key of ["F8", "Alt+C", "Control+Enter"]) expect([key, assessAction({ do: "key", key }, undefined, { unreadFocus: true }).risk]).toEqual([key, "commit"]);
    expect(assessAction({ do: "key", key: "Tab" }, undefined, { unreadFocus: true }).risk).toBe("read");
    expect(assessAction({ do: "key", key: "Shift+Tab" }, undefined, { unreadFocus: true }).risk).toBe("read");
    expect(assessAction({ do: "key", key: "Enter" }, undefined, {}).risk).toBe("navigate");
  });
  test("Back is the launchpad's own (its back button or the history), not a key into the frame: not refused", () => {
    expect(assessAction({ do: "key", key: 3 }, undefined, { unreadFocus: true }).risk).not.toBe("commit");
    expect(assessAction({ do: "key", key: "Enter" }, undefined, { unreadFocus: true }).reason).toContain("use key Back");
  });
});

// Field test 2026-12-12, F9 (and SAP-77): a link named for a query on bookings, a view switch.
describe("Fiori: reads refused by their labels in the field test run under writes off (F9)", () => {
  test("a link to a query on bookings and a Chart View button navigate", () => {
    expect(assessControl({ type: "sap.m.Link", id: "__link1-__clone40", text: "C_AcademicEventBookingQry", handlers: [] }, EN).risk).toBe("navigate");
    expect(assessControl({ type: "sap.m.Button", id: "__item42-button", text: "Chart View" }, EN).risk).toBe("navigate");
  });
  test("a button that books, and a view button with an act word, stay writes", () => {
    for (const text of ["Booking", "Book", "Create Booking", "Copy Chart View"]) expect([text, assessControl({ type: "sap.m.Button", id: "b", text }, EN).risk]).toEqual([text, "commit"]);
    expect(assessControl({ type: "sap.m.Link", id: "l", text: "Booking", handlers: [] }, EN).risk).toBe("commit");
  });
});

// SAP-121 (bench 0.7.2, O2C-08 and REP-03): links of a quick view, UI5's own, judged by the app they open.
describe("Fiori: links of a quick view or a smart link's popover (SAP-121)", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  const popover = { dialog: { type: "sap.m.Popover", title: "1400000003", text: "1400000003 Journal Entry Analyzer Manage Journal Entries" } };
  const qv = (text: string, href: string, more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Link", id: "__link51", text, href, handlers: ["(anonymous)"], quickView: { type: "sap.ui.comp.navpopover.Panel" }, ...popover, ...more });
  const run = (f: ControlFacts) => decide(off, normalizeAction({ do: "press", id: f.id }), assessAction({ do: "press", id: f.id }, f, EN)).run;
  test("a link to a display app runs with writes off", () => {
    for (const [text, href] of [
      ["Journal Entry Analyzer", "#AccountingDocument-analyzeGLLineItem?AccountingDocument=1400000003&ClearingAccountingDocument=1400000003"],
      ["Manage Journal Entries", "#AccountingDocument-manage?AccountingDocument=1400000003"],
      ["Manage Journal Entries - New version (recommended)", "#AccountingDocument-manageV2?AccountingDocument=1400000003"],
      ["90000627", "#BillingDocument-displayFactSheet?%2524C_BillingDocument_F0797.basicSearch=&AccountingDocument=1"],
      ["Display Billing Documents", "#BillingDocument-displayBillingDocument?BillingDocument=90000627"],
      ["Michael Muller", "https://host/sap/bc/ui2/flp#Supplier-displayFactSheet?Supplier=100"],
    ] as const) {
      const a = assessControl(qv(text, href), EN);
      expect([text, a.risk]).toEqual([text, "navigate"]);
      expect([text, run(qv(text, href))]).toEqual([text, true]);
    }
    // The popover's title link to the fact sheet: UI5's handler is named "press" (live S/4HANA 2025, 2026-12-14).
    expect(assessControl(qv("9400000124", "#AccountingDocument-displayFactSheet?AccountingDocument=9400000124", { handlers: ["press"] }), EN)).toMatchObject({ risk: "navigate", rule: "link of a quick view to a display app" });
    // A handler of the link's own named for moving only.
    expect(assessControl(qv("Journal Entry Analyzer", "#AccountingDocument-analyzeGLLineItem?AccountingDocument=1", { handlers: ["onNavigateToApp"] }), EN).risk).toBe("navigate");
    // In a quick view of sap.m (QuickView, QuickViewCard) as well.
    expect(assessControl(qv("Acme Corp", "#Customer-displayFactSheet?Customer=1", { quickView: { type: "sap.m.QuickViewCard" } }), EN).risk).toBe("navigate");
  });
  test("links that may write stay refused: change and create apps, function codes, edit mode, handlers that write", () => {
    const refused: [string, ControlFacts][] = [
      ["change app", qv("Change Billing Documents", "#BillingDocument-changeBillingDocument?BillingDocument=90000627")],
      ["create app", qv("Create Billing Documents - VF01", "#BillingDocument-createBillingDocuments?sap-xapp-state=X")],
      ["post app", qv("Post Incoming Payments", "#Customer-postIncomingPayment?Customer=1")],
      ["display word, then a write", qv("Display and Release", "#PurchaseOrder-displayAndRelease?PurchaseOrder=1")],
      ["action not known to only show", qv("Clear Items", "#Customer-clearOpenItems?Customer=1")],
      ["function code", qv("Display", "#Shell-startGUI?sap-ui2-tcode=*VF03%20DYNP_OKCODE=SICH")],
      ["edit mode", qv("Manage", "#SalesOrder-manage?preferredMode=edit")],
      ["handler named for a write", qv("Manage Journal Entries", "#AccountingDocument-manage?AccountingDocument=1", { handlers: ["onPostDocument"] })],
      // A handler of the link's own with another name is the app's, not UI5's: judged as before, not by the target.
      ["own handler clears", qv("Journal Entry Analyzer", "#AccountingDocument-manage?AccountingDocument=1", { handlers: ["onClearItems"] })],
      ["own handler cancels", qv("Journal Entry Analyzer", "#AccountingDocument-manage?AccountingDocument=1", { handlers: ["onCancel"] })],
      ["own handler assigns", qv("Journal Entry Analyzer", "#AccountingDocument-manage?AccountingDocument=1", { handlers: ["onAssign"] })],
      ["own handler recalculates", qv("Journal Entry Analyzer", "#AccountingDocument-manage?AccountingDocument=1", { handlers: ["onRecalculate"] })],
      ["own handlers, one named", qv("Journal Entry Analyzer", "#AccountingDocument-manage?AccountingDocument=1", { handlers: ["press", "onSetPriority"] })],
      ["page listens and writes", qv("Manage Journal Entries", "#AccountingDocument-manage?AccountingDocument=1", { quickView: { type: "sap.m.QuickView", handlers: ["onReleaseOnNavigate"] } })],
      ["page listens, no name", qv("Manage Journal Entries", "#AccountingDocument-manage?AccountingDocument=1", { quickView: { type: "sap.m.QuickView", handlers: ["(anonymous)"] } })],
      ["text says it writes", qv("Post", "#AccountingDocument-manage?AccountingDocument=1")],
      ["no address", qv("Journal Entry Analyzer", "")],
    ];
    for (const [what, f] of refused) {
      expect([what, assessControl(f, EN).risk]).toEqual([what, "commit"]);
      expect([what, run(f)]).toEqual([what, false]);
    }
  });
  test("the same link outside a quick view is judged as before: by its handler and its text", () => {
    const f = qv("Journal Entry Analyzer", "#AccountingDocument-analyzeGLLineItem?AccountingDocument=1");
    delete f.quickView;
    expect(assessControl(f, EN)).toMatchObject({ risk: "commit", rule: "button that is not known to be safe" });
  });
});
