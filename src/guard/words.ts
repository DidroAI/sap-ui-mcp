/**
 * What the texts and codes of SAP screens mean for the guard, in one table
 * for the three surfaces (SAP GUI for Windows, Web GUI, Fiori).
 *
 * The rule the surfaces build on it: a button, a menu entry, a function key
 * or a function code is a commit (it may write to SAP) unless it is known to
 * be safe. So there are two lists:
 *
 * - COMMIT_WORDS: verbs that write. A text that holds one is a commit, even
 *   when it also holds a safe word ("Save and back"). English, German,
 *   French, Spanish, Portuguese, Italian and Dutch.
 * - SAFE_WORDS: what moves around or only shows something. English, German,
 *   French and Spanish. A text is safe when it holds one of these, no commit
 *   word and no word for a function that acts (actWord), in every way it may
 *   be read (an "&" may mark a mnemonic or join two words).
 *
 * Safe words are trusted only when the session's logon language is one of
 * SAFE_LANGUAGES. In any other language a text proves nothing, and a button
 * or menu entry is safe only by its id, its function key or its function code.
 *
 * To cover a new case, add a word or a code here; the surfaces do not change.
 */

export type CommitLanguage = "en" | "de" | "fr" | "es" | "pt" | "it" | "nl";
export type SafeLanguage = "en" | "de" | "fr" | "es";

export const SAFE_LANGUAGES: readonly SafeLanguage[] = ["en", "de", "fr", "es"];

/** One meaning, and the words for it in each language. A word can be a phrase ("change status"). */
export interface WordRow<L extends string> {
  means: string;
  words: Partial<Record<L, string[]>>;
}

export const COMMIT_WORDS: WordRow<CommitLanguage>[] = [
  {
    means: "save",
    words: {
      en: ["save"],
      de: ["sichern", "speichern"],
      fr: ["sauvegarder", "enregistrer"],
      es: ["guardar", "grabar"],
      pt: ["gravar", "salvar", "guardar"],
      it: ["salvare", "salva"],
      nl: ["opslaan", "bewaren", "veiligstellen"],
    },
  },
  {
    // Also the noun ("Refresh with Posting", "Buchung", "Comptabilisation"), but not where it names a field (POSTING_FIELD).
    means: "post",
    words: {
      en: ["post", "posts", "posting", "postings", "book", "booking", "bookings"],
      de: ["buchen", "verbuchen", "buchung", "buchungen", "verbuchung"],
      fr: ["comptabiliser", "comptabilisation", "comptabilisations"],
      es: ["contabilizar", "contabilización", "contabilizaciones"],
      pt: ["lançar", "contabilizar", "lançamento", "lançamentos", "contabilização", "contabilizações"],
      it: ["registrare", "contabilizzare", "contabilizzazione", "contabilizzazioni"],
      nl: ["boeken", "boeking", "boekingen"],
    },
  },
  {
    means: "park or hold",
    words: { en: ["park", "hold"], de: ["vorerfassen", "merken"], fr: ["préenregistrer"], es: ["registrar preliminarmente"], pt: ["pré-editar"], it: ["preregistrare"], nl: ["voorlopig boeken"] },
  },
  {
    means: "delete",
    words: {
      en: ["delete", "remove", "deletion"],
      de: ["löschen", "loeschen", "entfernen", "löschvormerkung", "löschkennzeichen"],
      fr: ["supprimer", "effacer", "suppression"],
      es: ["borrar", "eliminar", "suprimir"],
      pt: ["eliminar", "excluir", "apagar"],
      it: ["eliminare", "cancellare", "elimina"],
      nl: ["verwijderen", "wissen"],
    },
  },
  {
    means: "release",
    words: { en: ["release"], de: ["freigeben", "freigabe"], fr: ["libérer"], es: ["liberar"], pt: ["liberar", "libertar"], it: ["rilasciare"], nl: ["vrijgeven"] },
  },
  {
    means: "approve or reject",
    words: {
      en: ["approve", "reject", "accept", "decline"],
      de: ["genehmigen", "ablehnen", "annehmen"],
      fr: ["approuver", "rejeter", "refuser", "accepter"],
      es: ["aprobar", "rechazar", "aceptar"],
      pt: ["aprovar", "rejeitar", "recusar", "aceitar"],
      it: ["approvare", "rifiutare", "respingere", "accettare"],
      nl: ["goedkeuren", "afwijzen", "accepteren"],
    },
  },
  {
    means: "reverse",
    words: {
      en: ["reverse", "reversal"],
      de: ["storno", "stornieren"],
      fr: ["extourner", "contre-passer", "annulation"],
      es: ["anular", "anulación"],
      pt: ["estornar", "estorno"],
      it: ["stornare", "storno"],
      nl: ["storneren", "terugboeken"],
    },
  },
  {
    means: "activate",
    words: {
      en: ["activate", "deactivate"],
      de: ["aktivieren", "deaktivieren"],
      fr: ["activer", "désactiver"],
      es: ["activar", "desactivar"],
      pt: ["ativar", "desativar"],
      it: ["attivare", "disattivare"],
      nl: ["activeren", "deactiveren"],
    },
  },
  {
    means: "lock or unlock",
    words: {
      en: ["lock", "unlock", "block", "unblock"],
      de: ["sperren", "entsperren"],
      fr: ["bloquer", "débloquer", "verrouiller", "déverrouiller"],
      es: ["bloquear", "desbloquear"],
      pt: ["bloquear", "desbloquear"],
      it: ["bloccare", "sbloccare"],
      nl: ["blokkeren", "deblokkeren"],
    },
  },
  {
    means: "send",
    words: {
      en: ["send", "submit"],
      de: ["senden", "absenden", "abschicken", "einreichen"],
      fr: ["envoyer", "soumettre"],
      es: ["enviar"],
      pt: ["enviar", "submeter"],
      it: ["inviare"],
      nl: ["verzenden", "versturen", "indienen"],
    },
  },
  {
    means: "create",
    words: { en: ["create"], de: ["anlegen", "erstellen"], fr: ["créer"], es: ["crear"], pt: ["criar"], it: ["creare", "crea"], nl: ["aanmaken", "creëren"] },
  },
  {
    means: "confirm",
    words: {
      en: ["confirm"],
      de: ["bestätigen", "rückmelden"],
      fr: ["confirmer", "valider"],
      es: ["confirmar"],
      pt: ["confirmar"],
      it: ["confermare", "conferma"],
      nl: ["bevestigen"],
    },
  },
  {
    // German and Spanish use one word for "update" and "refresh" (aktualisieren, actualizar): there it is read as refresh.
    means: "update",
    words: { en: ["update"], de: ["fortschreiben"], fr: ["mettre à jour"], pt: ["atualizar"], it: ["aggiornare", "aggiorna"], nl: ["bijwerken"] },
  },
  {
    means: "change a status",
    words: {
      en: ["change status", "set status", "status change"],
      de: ["status ändern", "status setzen"],
      fr: ["modifier le statut"],
      es: ["modificar status", "modificar estado"],
      pt: ["modificar status"],
      it: ["modificare stato"],
      nl: ["status wijzigen"],
    },
  },
  {
    // Logging off closes the user's sessions; unsaved data is lost.
    means: "log off",
    words: {
      // "End session" (System > End Session) closes one session; the questions before a log off say "end your session".
      en: ["log off", "logoff", "log out", "logout", "sign out", "signout", "sign off", "signoff", "end session", "end your session", "end the session", "end this session"],
      de: ["abmelden", "abmeldung", "anmeldung beenden", "sitzung beenden", "modus beenden"],
      fr: ["se déconnecter", "vous déconnecter", "déconnecter", "déconnexion", "fermer la session", "fermer session", "terminer la session", "mettre fin à la session", "fin de session", "fin de la session"],
      es: ["cerrar sesión", "cerrar la sesión", "finalizar sesión", "finalizar la sesión", "terminar sesión", "terminar la sesión", "salir del sistema", "desconectar", "desconectarse"],
      pt: ["encerrar sessão", "encerrar a sessão", "efetuar logoff", "terminar sessão", "terminar a sessão", "finalizar sessão", "finalizar a sessão", "fim de sessão", "fim da sessão", "sair do sistema", "desconectar"],
      it: ["disconnetti", "disconnettersi", "chiudi sessione", "chiudere la sessione", "termina sessione", "terminare la sessione"],
      nl: ["afmelden", "uitloggen", "sessie beëindigen", "sessie afsluiten"],
    },
  },
  {
    // The repository and Customizing: recording an object in a transport request, or undoing a modification of SAP's code.
    means: "change the repository",
    words: {
      en: ["include in request", "include in transport", "include in transport request", "add to transport", "add to transport request", "add to request", "reset modification", "reset modifications", "undo modification", "undo modifications", "discard modification", "discard modifications"],
      de: ["in auftrag aufnehmen", "in transportauftrag aufnehmen", "zum transportauftrag hinzufügen", "zum auftrag hinzufügen", "modifikation zurücksetzen", "modifikationen zurücksetzen", "modifikation rückgängig", "modifikationen rückgängig", "modifikation zurücknehmen", "modifikationen zurücknehmen"],
      fr: ["ajouter à l'ordre de transport", "ajouter à l'ordre", "réinitialiser modification", "réinitialiser la modification", "annuler la modification"],
      es: ["añadir a orden de transporte", "añadir a la orden de transporte", "añadir a orden", "deshacer modificación", "deshacer la modificación"],
    },
  },
  {
    // SAP-182: renaming an object (a user, a configuration, a menu) writes its new name ("Rename Configuration").
    means: "rename",
    words: { en: ["rename", "renaming"], de: ["umbenennen", "umbenennung"], fr: ["renommer", "renommage"], es: ["renombrar", "cambiar nombre", "cambiar el nombre"], pt: ["renomear"], it: ["rinominare"], nl: ["hernoemen"] },
  },
  {
    // Document management: checking an original in or out writes its status ("Check" alone only checks input).
    means: "check in or out",
    words: { en: ["check in", "check out", "check-in", "check-out"], de: ["einchecken", "auschecken"] },
  },
  {
    means: "complete, publish or load",
    words: {
      en: ["withdraw", "complete", "publish", "upload", "import"],
      de: ["zurückziehen", "abschließen", "veröffentlichen", "hochladen", "importieren"],
      fr: ["retirer", "clôturer", "publier", "télécharger", "importer"],
      es: ["retirar", "completar", "publicar", "cargar", "importar"],
      pt: ["retirar", "concluir", "publicar", "carregar", "importar"],
      it: ["ritirare", "completare", "pubblicare", "caricare", "importare"],
      nl: ["intrekken", "afsluiten", "publiceren", "uploaden", "importeren"],
    },
  },
  {
    // SAP-97. "Finalizar" (Spanish, Portuguese) is left out: in Spanish it is the exit of a popup (SAFE_WORDS), and the
    // words of all languages are read together. Portuguese "concluir" is a commit word already (complete).
    means: "finalize or commit",
    words: {
      en: ["finalize", "finalise", "commit"],
      de: ["finalisieren", "fertigstellen", "festschreiben"],
      fr: ["finaliser"],
      pt: ["efetivar"],
      it: ["finalizzare"],
      nl: ["finaliseren", "vastleggen"],
    },
  },
  {
    // Not where it names a field ("+/- Sign", "Sign Indicator") or the logon ("Sign In"): SIGN_FIELD.
    means: "sign",
    words: { en: ["sign", "e-sign"], de: ["signieren", "unterschreiben"], fr: ["signer"], es: ["firmar"], pt: ["assinar"], it: ["firmare"], nl: ["ondertekenen"] },
  },
  {
    // Not where it names an object ("Transfer Order", "Display Transfer Order", "Stock Transfer"): TRANSFER_OBJECT.
    means: "transfer",
    words: {
      en: ["transfer"],
      de: ["übertragen", "transferieren", "umbuchen"],
      fr: ["transférer"],
      es: ["transferir", "traspasar"],
      pt: ["transferir"],
      it: ["trasferire"],
      nl: ["overdragen", "overboeken"],
    },
  },
  {
    means: "generate or convert",
    words: {
      en: ["generate", "regenerate", "convert"],
      de: ["generieren", "konvertieren", "umwandeln"],
      fr: ["générer", "convertir"],
      es: ["generar", "convertir"],
      pt: ["gerar", "converter"],
      it: ["generare", "convertire"],
      nl: ["genereren", "converteren", "omzetten"],
    },
  },
];

/**
 * "Cancel" alone leaves a screen; "Cancel document", "Cancel: Billing
 * Document", "Invoice Cancel", "Cancel 10 items", "Annuler la facture"
 * reverse something. An allow list: a cancel word is safe only when it is
 * the whole text, but for its key ("Cancel (F12)", "Cancel [Esc]", "Cancel -
 * F12") and a closing "..." or punctuation. Any other letter or digit,
 * before or after it, makes it a commit. (German has two words: "Abbrechen"
 * leaves, "Stornieren" reverses.)
 */
const CANCEL_WORDS = ["cancel", "cancellation", "annuler", "cancelar", "annulla", "annullare", "annuleren"];

/**
 * "Do not save", "Exit without saving", "Nicht sichern", "Beenden ohne Sichern": the opposite of the word
 * that follows, when it stands right before it. "No", "Non", "Não" may be a number ("Doc No Delete") or an
 * answer: they excuse only a save word, and only when the text opens with them ("No grabar", "Non salvare").
 */
const NEGATION = /(?<![\p{L}\p{N}])(do not|don['’]?t|without|not|nicht|ohne|ne pas|sans|sin|sem|senza|niet|zonder)\s*$/iu;
const NO_FIRST = /^(no|non|não)\s*$/iu;
const negated = (before: string, means: string) => NEGATION.test(before) || (means === "save" && NO_FIRST.test(before));

export const SAFE_WORDS: WordRow<SafeLanguage>[] = [
  { means: "back", words: { en: ["back"], de: ["zurück"], fr: ["retour"], es: ["atrás", "volver", "regresar"] } },
  {
    means: "exit",
    words: { en: ["exit", "close"], de: ["beenden", "verlassen", "schließen"], fr: ["quitter", "terminer", "fermer"], es: ["salir", "finalizar", "cerrar"] },
  },
  { means: "cancel", words: { en: ["cancel"], de: ["abbrechen"], fr: ["annuler"], es: ["cancelar"] } },
  {
    means: "enter",
    words: { en: ["enter", "continue", "ok"], de: ["weiter", "eingabe", "ok"], fr: ["continuer", "suite", "entrée", "ok"], es: ["continuar", "intro", "ok"] },
  },
  { means: "no", words: { en: ["no"], de: ["nein"], fr: ["non"], es: ["no"] } },
  {
    means: "display",
    words: {
      en: ["display", "show", "hide", "details", "detail", "more", "less"],
      de: ["anzeigen", "einblenden", "ausblenden", "details", "detail", "mehr", "weniger"],
      fr: ["afficher", "masquer", "détails", "détail", "plus", "moins"],
      es: ["visualizar", "mostrar", "ocultar", "detalles", "detalle", "más", "menos"],
    },
  },
  { means: "find", words: { en: ["find", "search"], de: ["suchen", "weitersuchen", "finden"], fr: ["rechercher", "chercher"], es: ["buscar"] } },
  { means: "help", words: { en: ["help"], de: ["hilfe"], fr: ["aide"], es: ["ayuda"] } },
  {
    // Menu entries that only show information (System > Status, Environment > Document flow). "Document list": FB03's
    // "Document List (Create Document List/Find Documents)" opens the document list report (field test 2026-12-17).
    // "Incompletion log" (Edit > Incompletion log, Ctrl+F8, of a sales document: VA01/VA02, VA21/VA22, VA11) lists the
    // fields still missing and saves nothing (SAP-209, GitHub #236, live ECC 2026-12-17). A delivery's "Incompleteness"
    // (VL01N/VL02N, Shift+F9) is another name and is not covered.
    // "Change status" and the like are commit words, which are checked first.
    means: "show information",
    words: {
      en: ["status", "overview", "information", "info", "technical information", "document flow", "history", "where-used list", "documentation", "document list", "incompletion log"],
      de: ["status", "übersicht", "information", "informationen", "technische information", "belegfluss", "historie", "verwendungsnachweis", "dokumentation", "belegliste", "unvollständigkeitsprotokoll"],
      fr: ["statut", "aperçu", "vue d'ensemble", "information", "informations", "flux de documents", "historique", "cas d'emploi", "documentation"],
      es: ["status", "estado", "resumen", "información", "flujo de documentos", "historial", "lista de utilización", "documentación"],
    },
  },
  {
    means: "value help",
    words: {
      en: ["value help", "possible entries", "input help"],
      de: ["wertehilfe", "eingabehilfe", "eingabemöglichkeiten"],
      fr: ["aide à la saisie", "entrées possibles"],
      es: ["ayuda para entradas", "entradas posibles"],
    },
  },
  {
    means: "expand or collapse",
    words: {
      en: ["expand", "collapse"],
      de: ["expandieren", "aufklappen", "zuklappen", "komprimieren", "aufreißen"],
      fr: ["développer", "réduire", "déployer"],
      es: ["expandir", "desplegar", "comprimir", "contraer"],
    },
  },
  { means: "refresh", words: { en: ["refresh"], de: ["aktualisieren", "auffrischen"], fr: ["actualiser", "rafraîchir"], es: ["actualizar", "refrescar"] } },
  {
    means: "next or previous",
    words: {
      en: ["next", "previous", "first page", "last page", "page up", "page down"],
      de: ["nächste", "nächster", "nächstes", "nächsten", "vorige", "voriger", "voriges", "vorigen", "vorherige", "vorheriger", "vorheriges", "vorherigen", "erste seite", "letzte seite"],
      fr: ["suivant", "suivante", "précédent", "précédente", "première page", "dernière page"],
      es: ["siguiente", "anterior", "primera página", "última página"],
    },
  },
  {
    // A classic list wider than the window (SE16's 250 characters): its columns move sideways; nothing is sent but the view.
    means: "list columns",
    words: {
      en: ["list width left", "list width right", "first column", "last column"],
      de: ["listbreite links", "listbreite rechts", "erste spalte", "letzte spalte"],
      fr: ["première colonne", "dernière colonne"],
      es: ["primera columna", "última columna"],
    },
  },
  {
    means: "sort",
    words: {
      en: ["sort", "ascending", "descending"],
      de: ["sortieren", "aufsteigend", "absteigend"],
      fr: ["trier", "tri", "croissant", "décroissant"],
      es: ["ordenar", "clasificar", "ascendente", "descendente"],
    },
  },
  { means: "filter", words: { en: ["filter", "filters"], de: ["filter", "filtern"], fr: ["filtre", "filtres", "filtrer"], es: ["filtro", "filtros", "filtrar"] } },
  {
    // A list's totals and subtotals (ALV "Total (Ctrl+F6)", "Subtotals..."): they are computed for the view, nothing is posted.
    means: "totals",
    words: {
      en: ["total", "totals", "subtotal", "subtotals"],
      de: ["summe", "summen", "summieren", "zwischensumme", "zwischensummen"],
      fr: ["total", "totaux", "sous-total", "sous-totaux"],
      es: ["total", "totales", "subtotal", "subtotales", "totalizar"],
    },
  },
  {
    means: "print preview",
    words: { en: ["print preview"], de: ["druckvorschau", "druckansicht"], fr: ["aperçu avant impression"], es: ["presentación preliminar", "vista previa"] },
  },
  {
    // A preview shows what would be printed or issued ("Header output preview"); nothing is issued.
    means: "preview",
    words: { en: ["preview"], de: ["vorschau"], es: ["previsualización"] },
  },
  {
    means: "choose or select",
    words: {
      en: ["choose", "select", "select all", "deselect all"],
      de: ["auswählen", "wählen", "markieren", "entmarkieren"],
      fr: ["sélectionner", "choisir", "désélectionner"],
      es: ["seleccionar", "elegir", "marcar", "desmarcar"],
    },
  },
  { means: "go", words: { en: ["go"], de: ["los"] } },
  {
    // Checking input ("Check Screen Data", "Check consistency of entry", "Check Entries") validates it and
    // writes nothing; saving after a check is a separate function. "Check in" and "check out" are commit words.
    means: "check input",
    words: { en: ["check", "consistency check"], de: ["prüfen", "überprüfen", "prüfung"], fr: ["vérifier", "contrôler", "contrôle"], es: ["verificar", "comprobar"] },
  },
  {
    // Selection criteria: multiple selection of a select-option, getting a saved selection variant.
    // Saving or deleting a variant holds a commit word ("Save as Variant...", "Delete Variant").
    means: "selection criteria and variants",
    words: {
      en: ["selection", "selections", "multiple selection", "variant", "variants", "sel. criteria", "sel.criteria", "selection criteria", "dynamic selections", "free selections"],
      de: ["selektion", "selektionen", "mehrfachselektion", "variante", "varianten", "selektionskriterien", "sel.-kriterien", "sel.kriterien", "dynamische selektionen", "freie abgrenzungen"],
      fr: ["sélection", "sélections", "sélection multiple", "variante", "variantes", "critères de sélection", "sélections dynamiques"],
      es: ["selección", "selecciones", "selección múltiple", "variante", "variantes", "criterios de selección", "selecciones dinámicas"],
    },
  },
  {
    // How a list looks: its layout (columns, order, sorting) in the "Change Layout" dialog, choosing or managing
    // layouts. Only the view changes; "Save layout" and "Delete layout" hold commit words, which are checked first.
    means: "list layout",
    words: {
      en: ["layout", "layouts", "change layout", "display variant", "column set"],
      de: ["layout", "layouts", "anzeigevariante", "anzeigevarianten", "spaltenauswahl"],
      fr: ["mise en forme", "mises en forme", "variante d'affichage"],
      es: ["disposición", "disposiciones", "layout", "variante de visualización"],
    },
  },
  {
    // Moving to another object of the same kind ("Other Material", "Other Customer") or to more entries of
    // the same data ("Other...", "Other communication..."): input of the current object stays unsaved.
    means: "another object or more entries",
    words: { en: ["other"], de: ["anderes", "andere", "anderer", "anderen", "weitere"], fr: ["autre", "autres"], es: ["otro", "otra", "otros", "otras"] },
  },
  {
    // The organizational levels (plant, sales organization...) an object is shown or entered for.
    means: "organizational levels",
    words: {
      // "Organizational data (Ctrl+F9)" (VF05, VA01): a popup for the sales area the list or the document is for.
      en: ["organizational levels", "org. levels", "organizational data", "org. data"],
      de: ["organisationsebenen", "org.-ebenen", "org.ebenen", "organisationsdaten", "org.-daten"],
      fr: ["niveaux organisationnels", "niveaux d'organisation", "niveaux org.", "données organisationnelles"],
      es: ["niveles organizativos", "niveles org.", "datos organizativos", "datos organizacionales"],
    },
  },
  {
    // Empty lines to type into (SM30 "New Entries", "New entry" on a warning): nothing is saved before Save.
    means: "new entries",
    words: {
      en: ["new entry", "new entries"],
      de: ["neuer eintrag", "neue einträge"],
      fr: ["nouvelle entrée", "nouvelles entrées"],
      es: ["nueva entrada", "entradas nuevas"],
    },
  },
  {
    // Opening an existing object by its number (BP's "Open BP"): it is shown, and changed only after Save.
    means: "open an object",
    words: {
      en: ["open bp", "open business partner"],
      de: ["gp öffnen", "geschäftspartner öffnen"],
      fr: ["ouvrir pa", "ouvrir partenaire"],
      es: ["abrir ic", "abrir interlocutor comercial"],
    },
  },
  {
    // Whole labels only (WHOLE_LABEL): the cursor moves to an entry of a list ("Position..." in SM30's views, "Position
    // cursor" on a value help's hit list). In German "Position" is also a document's item: alone, it only moves to it;
    // with any other word ("Position anlegen", "Position übernehmen") the label is judged by that word.
    means: "position",
    words: {
      en: ["position", "position cursor", "position cursor on entry"],
      de: ["position", "positionieren", "cursor positionieren"],
      fr: ["position", "positionner", "positionner curseur", "positionner le curseur"],
      es: ["posición", "posicionar", "posicionar cursor", "posicionar el cursor"],
    },
  },
  {
    // Whole labels only (WHOLE_LABEL): a button that switches how the same data is shown ("Text View" in SU53,
    // "Chart View" in a Fiori list). Any other word beside "view" is judged by itself. MD04's "Switch to Individual
    // Lines" is the way back from "Switch to Period Totals" (one button, BUTTON_EZ_PS; field test 2026-12-23, SAP-219):
    // English only, as it was seen.
    means: "view switch",
    words: {
      en: ["text view", "chart view", "table view", "list view", "tree view", "grid view", "graphic view", "graphical view", "card view", "hierarchy view", "switch to individual lines"],
      de: ["textansicht", "diagrammansicht", "tabellenansicht", "listenansicht", "baumansicht", "grafikansicht", "kartenansicht", "hierarchieansicht"],
      fr: ["vue texte", "vue graphique", "vue tableau", "vue liste", "vue arborescente", "vue hiérarchique"],
      es: ["vista de texto", "vista de gráfico", "vista de tabla", "vista de lista", "vista de árbol", "vista jerárquica"],
    },
  },
  {
    // Whole labels only (WHOLE_LABEL): a button that opens a list of records and names nothing else: "Worklist (F6)"
    // (STMS: the requests and proposals waiting for the user), "Saved Lists (Shift+F4)" (SQVI, SQ01: the lists saved
    // earlier, shown), "Own jobs (Shift+F2)" (SM36: the user's jobs in SM37's list; field test 2026-12-16). A noun alone
    // opens what it names; "Generate Worklist", "Save List" are judged by their other word. "List of Users with All
    // Roles" and "... Profiles" are the tooltips of "Roles" and "Profiles" in the list of SUIM's users report
    // (RSUSR002; field test 2026-12-23, SAP-219): English only, as they were seen.
    means: "list of records",
    words: {
      en: ["worklist", "work list", "saved lists", "saved list", "own jobs", "my jobs", "list of users with all roles", "list of users with all profiles"],
      de: ["arbeitsvorrat", "arbeitsliste", "gesicherte listen", "gesicherte liste", "eigene jobs"],
      fr: ["liste de travail", "listes sauvegardées", "liste sauvegardée"],
      es: ["lista de trabajo", "listas grabadas", "lista grabada"],
    },
  },
  {
    // Whole labels only (WHOLE_LABEL): a count of the rows a selection finds ("Number of Entries (F7)" in SE16N, SE16 and
    // SE11's Utilities): SAP shows the number in a message and reads nothing else (field test 2026-12-15). With any other
    // word ("Number of Entries to Delete") the label is judged by that word.
    means: "count entries",
    words: {
      en: ["number of entries", "no. of entries", "count entries"],
      de: ["anzahl einträge", "anzahl der einträge", "anzahl einträge ermitteln"],
      fr: ["nombre d'entrées", "nombre entrées", "nombre d'enregistrements"],
      es: ["número de entradas", "cantidad de entradas", "número de registros"],
    },
  },
  {
    // Whole labels only (WHOLE_LABEL): a Basis monitor's button that shows the state of the system and changes nothing
    // (field test 2026-12-16): STMS's "Transport Routes" opens the routes in display mode (changing them is a mode
    // switch of its own, with a lock), SM66's "Active Work Processes Only" filters the list it shows and, pressed, the
    // same button reads "All Work Processes" and shows them all again (field test 2026-12-17). ST22's "Statistics (F6)"
    // shows the counts of the runtime errors. With any other word ("Change Transport Routes", "Reset Statistics") the
    // label is judged by that word. SM59's "Connection Test" stays refused: it starts the registered program, sends a
    // request or logs on (#179).
    means: "system monitor display",
    words: {
      en: ["transport routes", "active work processes only", "all work processes", "statistics"],
      de: ["transportwege", "statistik"],
      fr: ["statistiques"],
      es: ["estadísticas"],
    },
  },
  {
    means: "SAP Easy Access navigation",
    words: {
      en: ["sap menu", "user menu"],
      de: ["sap menü", "benutzermenü"],
      fr: ["menu sap", "menu utilisateur"],
      es: ["menú sap", "menú de usuario"],
    },
  },
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * Whole words: "post" is not in "postal" or "posting", "save" is not in "unsaved". `g` only for a loop over
 * exec. `sep` is what a space in a word matches: commit words also take a hyphen ("Log-Off", "Sign-out").
 */
const wholeWords = (words: string[], flags = "iu", sep = "\\s+") =>
  new RegExp(`(?<![\\p{L}\\p{N}])(${words.map((w) => escapeRe(w).replace(/ /g, sep)).join("|")})(?![\\p{L}\\p{N}])`, flags);
const COMMIT_SEP = "[\\s-]+";

const COMMIT_RE = COMMIT_WORDS.map((row) => ({ means: row.means, re: wholeWords(Object.values(row.words).flat(), "giu", COMMIT_SEP) }));
const CANCEL_RE = wholeWords(CANCEL_WORDS);
/**
 * What a cancel word may name and still only leave the screen: the dialog itself ("Cancel dialog (Escape)", Web GUI's
 * tooltip of a popup's Cancel in SUIM, field test 2026-12-12 F9). A dialog, a window or a popup is no object in SAP
 * that can be cancelled; anything else after the word ("Cancel document", "Cancel order") still cancels a document.
 */
const CANCEL_DIALOG = "(?:\\s+(?:the\\s+|this\\s+|la\\s+|le\\s+|el\\s+)?(?:dialog|dialogue|dialog\\s+box|window|popup|pop-up|fenêtre|diálogo|ventana|search|recherche|búsqueda|busqueda))?";
const CANCEL_ALONE = new RegExp(`^(${CANCEL_WORDS.join("|")})${CANCEL_DIALOG}$`, "iu");
/** The keys of SAP's dialog Cancel, and the cancel words Web GUI repeats in its tooltip: "(F12)", "(Esc)", "(Cancel (F12))". */
const CANCEL_KEY = new RegExp(`^(${[...CANCEL_WORDS, "f12", "esc", "escape", "échap"].join("|")})$`, "iu");
const OPENS: Record<string, string> = { ")": "(", "]": "[" };
/** The text without what ends it and says nothing: spaces, "...", "…", ".", ":", "!", "?". A loop, not a regex: no ReDoS. */
function trimTail(s: string): string {
  let n = s.length;
  while (n > 0 && /[\s.…:!?]/u.test(s[n - 1] ?? "")) n--;
  return s.slice(0, n);
}
/**
 * A text without the dialog-cancel key it ends with: "(F12)", "[Esc]", "- F12", nested as Web GUI writes it
 * ("(Cancel   (F12))"). Only F12, Esc and cancel words go: "Cancel (Shift+F2)" and "Cancel (Billing
 * Document)" keep what they say. Brackets are walked, not matched by regex.
 */
function withoutKey(t: string): string {
  let s = trimTail(t);
  for (;;) {
    const close = s[s.length - 1] ?? "";
    const open = OPENS[close];
    if (open) {
      let i = s.length - 1;
      for (let depth = 0; i >= 0; i--) {
        if (s[i] === close) depth++;
        else if (s[i] === open && --depth === 0) break;
      }
      if (i < 0) return s;
      const keys = s.slice(i + 1, -1).split(/[\s()[\]]+/).filter(Boolean);
      if (!keys.length || !keys.every((w) => CANCEL_KEY.test(w))) return s;
      s = trimTail(s.slice(0, i));
      continue;
    }
    const cut = s.lastIndexOf(" ");
    const key = s.slice(cut + 1);
    const before = s.slice(0, Math.max(cut, 0)).trimEnd();
    if (cut > 0 && CANCEL_KEY.test(key) && /[-–]$/.test(before) && !CANCEL_ALONE.test(key)) {
      s = trimTail(before.slice(0, -1));
      continue;
    }
    return s;
  }
}
/** A sentence ends with "?", "!" or a period before a space (not "..."). */
const SENTENCE_END = /[?!？]|(?<!\.)\.\s/u;
const HAS_WORD = /[\p{L}\p{N}]/u;
/** A cancel word with a letter or a digit after it: "Cancel: Billing Document", "Do you want to cancel the invoice?". */
const CANCEL_THEN = new RegExp(`(?<![\\p{L}\\p{N}])(${CANCEL_WORDS.join("|")})(?![\\p{L}\\p{N}])[^\\p{L}\\p{N}]*[\\p{L}\\p{N}]`, "iu");
/**
 * Does a text cancel something other than the dialog? A label (one sentence) is an allow list: it cancels
 * the dialog only when it is a cancel word alone, but for its key and punctuation; "Invoice Cancel",
 * "Document: Cancel", "Cancel 10 items" cancel a document. A popup's text of several sentences ends with the
 * labels of its buttons ("Your entries will be lost. Leave Page Cancel"): there a cancel word cancels a
 * document when something follows it ("Do you want to cancel the invoice?").
 */
function cancelsDocument(t: string): boolean {
  if (!CANCEL_RE.test(t)) return false;
  if (t.split(SENTENCE_END).filter((part) => HAS_WORD.test(part)).length > 1) return CANCEL_THEN.test(withoutKey(t));
  return !CANCEL_ALONE.test(withoutKey(t));
}
/**
 * German writes "Status overview" as one word, "Statusübersicht": a whole-word
 * match on "übersicht" misses it. These nouns only show something, whatever
 * stands before them in a compound ("Positionsübersicht", "Ausgabevorschau").
 */
const SAFE_COMPOUND_ENDS_DE = ["übersicht", "anzeige", "vorschau", "information", "informationen", "historie", "dokumentation", "hilfe", "details"];
/**
 * "No" answers a popup only as the whole label, but for its key ("No (F8)", "No (Ctrl+F8)"), punctuation, and
 * a tail that only declines: "No to All", "No, do not save", "No guardar". In any other text it is a prefix or
 * a number ("Non-Validating Action", "Doc. No. Ranges", "No. of Items"), which says nothing safe. A tail of a
 * save word alone ("No, save") is a commit to commitWord, which safeMeaning asks first.
 */
const NO_KEY = "\\s*[([]\\s*(?:(?:ctrl|strg|control|shift|umsch|umschalt|alt|maj|mayús|mayus)\\s*\\+\\s*)*(?:f\\d{1,2}|esc|escape)\\s*[)\\]]";
const SAVE_WORDS = Object.values(COMMIT_WORDS.find((r) => r.means === "save")?.words ?? {}).flat();
const NO_TAIL = `(?:\\s*[,:–-]\\s*|\\s+)(?:to\\s+all|(?:(?:do\\s+not|don['’]?t|not|nicht|ne\\s+pas)\\s+)?(?:${SAVE_WORDS.map(escapeRe).join("|")}))`;
const answerOnly = (words: string[]) => new RegExp(`^(${words.map(escapeRe).join("|")})(?:${NO_TAIL})?(?:${NO_KEY})?[\\s.!?:,…]*$`, "iu");
/**
 * Rows of SAFE_WORDS that make a label safe only as the whole label, but for a closing "..." and punctuation:
 * "Position..." moves the cursor; in "Position Transfer" the other word decides (field test 2026-12-12 F9).
 */
const WHOLE_LABEL = new Set(["position", "view switch", "list of records", "count entries", "system monitor display"]);
const wholeLabel = (words: string[]) => new RegExp(`^(?:${words.map((w) => escapeRe(w).replace(/ /g, "\\s+")).join("|")})[\\s.!?:,…]*$`, "iu");
const SAFE_RE = [
  ...SAFE_WORDS.map((row) => {
    const words = Object.values(row.words).flat();
    return { means: row.means, re: row.means === "no" ? answerOnly(words) : WHOLE_LABEL.has(row.means) ? wholeLabel(words) : wholeWords(words) };
  }),
  { means: "show information", re: new RegExp(`(?<![\\p{L}\\p{N}])\\p{L}+(${SAFE_COMPOUND_ENDS_DE.join("|")})(?![\\p{L}\\p{N}])`, "iu") },
];

/**
 * Characters that show nothing and split a word for a regex: a soft hyphen (U+00AD, "Sa\u00ADve"), the zero-width
 * space, joiners and word joiner (U+200B-U+200D, U+2060), the byte order mark (U+FEFF), and every other format
 * character (\p{Cf}: direction marks, invisible operators) or the combining grapheme joiner (U+034F). SAP and
 * UI5 hyphenate long labels with soft hyphens. Taken out before any word is matched, on every surface.
 */
const INVISIBLE = /[\p{Cf}\u034F]/gu;
/**
 * A text as the word tables read it: without the characters that show nothing (INVISIBLE), and with fullwidth
 * and compatibility letters folded (NFKC): "Sa\u00ADve" and "Ｓａｖｅ" are "Save", "ﬁ" is "fi". A fullwidth or
 * ligature letter shows as the letter and splits no word for the reader, only for a regex.
 */
export const visible = (s: string | undefined): string => (s ?? "").replace(INVISIBLE, "").normalize("NFKC").replace(INVISIBLE, "");
/** One space, and read as the word tables read it (visible). */
export const spaced = (s: string | undefined) => visible(s).replace(/\s+/g, " ").trim();

/** Every string of a value read as `visible` reads it (arrays and plain objects copied): for a surface's facts before it judges them. */
export function folded<T>(v: T): T {
  if (typeof v === "string") return visible(v) as T;
  if (Array.isArray(v)) return v.map(folded) as T;
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, folded(x)])) as T;
  return v;
}
/** An "&" before a letter or a digit marks a mnemonic in SAP's menus ("S&ave", "Log &Off"); "&&" is a written "&". */
const MNEMONIC = /&&|&(?=[\p{L}\p{N}])/gu;

/**
 * A text as it reads: composed Unicode ("lo\u0308schen" is "löschen"), one space, and without the "&" that
 * marks a mnemonic letter ("S&ave & Exit" is "Save & Exit"). A surface that takes words out of a text before
 * it asks commitWord reads the text with this first.
 */
export function plainText(s: string | undefined): string {
  return spaced(s).replace(MNEMONIC, (m) => (m === "&&" ? "&" : ""));
}
const clean = plainText;

/**
 * The abbreviations SAP writes where a label is short ("Inv. Cancel", "Canc. Billing Doc.", "Storn.", "Lösch."),
 * with the word each stands for: a commit word, or the object a cancel word reverses ("Inv." is invoice: "Inv.
 * Cancel" cancels one). Only with their dot, which also ends a "sentence" for the cancel rule (cancelsDocument):
 * read without it, "Inv. Cancel" was a bare Cancel. Where one abbreviation stands for two words, it reads as the
 * one that writes ("Rev." reverse, not revision; "Del." delete), but for "Del." before what a delivery has
 * ("Del. date", "Del. schedule") and "Rel."/"Rev." before what a release or revision has ("Rel. Notes", "Rev.
 * Date"). "Disp." stays unknown: display, dispatch or Disposition (MRP). The words written out serve the commit
 * and act checks only, never a safe word: an abbreviation never makes a label safe ("Canc." is no dialog Cancel).
 */
const ABBREVIATIONS: Record<string, string> = {
  inv: "invoice",
  canc: "cancel",
  cncl: "cancel",
  rev: "reverse",
  revers: "reverse",
  del: "delete",
  dele: "delete",
  dlt: "delete",
  chg: "change",
  chng: "change",
  rel: "release",
  rls: "release",
  appr: "approve",
  apprv: "approve",
  rej: "reject",
  pst: "post",
  upd: "update",
  crt: "create",
  compl: "complete",
  blk: "block",
  storn: "storno",
  lösch: "löschen",
  loesch: "löschen",
  sich: "sichern",
  speich: "speichern",
  buch: "buchen",
  freig: "freigeben",
  genehm: "genehmigen",
  suppr: "supprimer",
  annul: "annuler",
  elim: "eliminar",
  contab: "contabilizar",
};
const ABBREVIATION_RE = new RegExp(`(?<![\\p{L}\\p{N}])(${Object.keys(ABBREVIATIONS).join("|")})\\.(?=(\\s*)(\\p{L}*))`, "giu");
/** What a delivery has: "Del." before one of these is delivery ("Del. date", "Del. schedule"). */
const DELIVERY_NOUNS = /^(date|dates|schedule|schedules|sched|address|addr|note|notes|qty|quantity|time|priority|prio|plant|type|types|terms)$/iu;
/** What a release or a revision has: "Rel."/"Rev." before one of these is release notes or a revision ("Rel. Notes", "Rev. Date"). */
const RELEASE_NOUNS = /^(notes|note|date|dates|level|lvl|no|nr|number|version|vers)$/iu;
/** The text with its abbreviations written out ("Inv. Cancel" -> "invoice Cancel"), or undefined when it has none. */
function expanded(t: string): string | undefined {
  let any = false;
  const out = t.replace(ABBREVIATION_RE, (m: string, abbr: string, space: string, next: string) => {
    const a = abbr.toLowerCase();
    if ((a === "del" || a === "dele") && DELIVERY_NOUNS.test(next)) return m;
    if ((a === "rel" || a === "rev") && RELEASE_NOUNS.test(next)) return m;
    any = true;
    return `${ABBREVIATIONS[a] ?? abbr}${space ? "" : " "}`;
  });
  return any ? spaced(out) : undefined;
}

/**
 * Every way a text may be read, so that a check fails closed: an "&" may mark a mnemonic ("S&ave") or join
 * two words ("Save&Close"), camel case joins words ("ReleaseToAccounting": read apart for a commit word only),
 * and an abbreviation stands for its word ("Inv. Cancel": ABBREVIATIONS; with `expand`, for the commit and act
 * checks only). The commit checks match each; a text is safe only when none holds a commit.
 */
function readings(s: string | undefined, camel = false, expand = camel): string[] {
  const t = spaced(s);
  const base = !t.includes("&") ? (t ? [t] : []) : [plainText(t), spaced(t.replace(/&/g, " "))].filter(Boolean);
  // For a commit word: words run together in camel case ("ReleaseToAccounting", a function name shown as its text) read apart too.
  const apart = camel ? base.map((x) => x.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")) : [];
  const all = [...base, ...apart.filter((x) => !base.includes(x))];
  if (!expand) return all;
  return [...all, ...all.map(expanded).filter((x): x is string => !!x && !all.includes(x))];
}

/**
 * A posting noun that names a field or a record shown, not a function: "Posting Date", "Posting Key", "Posting
 * Details", "Posting Log", "Fecha de contabilización". Only the nouns: "Post Date", "Posting Run" stay commits.
 */
const POSTING_NOUN = /^(?:posting|postings|booking|bookings|buchung|buchungen|verbuchung|comptabilisations?|contabilización|contabilizaciones|lançamentos?|contabilização|contabilizações|contabilizzazion[ei]|boekingen|boeking)$/iu;
// A query, a cube or a CDS view on postings or bookings reads them ("C_AcademicEventBookingQry", read apart as "... Booking
// Qry": a link of the Query Browser, field test 2026-12-12 F9, SAP-77).
const FIELD_AFTER = /^\s+(?:date|dates|period|periods|key|keys|year|month|day|time|details?|logs?|overview|list|history|messages?|qry|query|queries|cube)(?![\p{L}\p{N}])/iu;
const FIELD_BEFORE = /(?<![\p{L}\p{N}])(?:date|fecha|data|période|periodo|período|clé|clave|chiave|chave)\s+(?:de|del|di|da|du|della|do)\s*$/iu;
const namesField = (t: string, m: RegExpExecArray) => POSTING_NOUN.test(m[0]) && (FIELD_AFTER.test(t.slice(m.index + m[0].length)) || FIELD_BEFORE.test(t.slice(0, m.index)));
/**
 * "Transfer" as the noun of an object shown (SAP-97): "Transfer Order", "Display Transfer Order 1234", "Transfer
 * Requirement", "Stock Transfer". The verb ("Transfer", "Transfer Stock") stays a commit; so does any other commit
 * word beside the noun ("Create Transfer Order").
 */
const TRANSFER_OBJECT_AFTER = /^\s+(?:orders?|requirements?|rules?|structures?|prices?|dates?|status|logs?|overview|list|history|types?|items?)(?![\p{L}\p{N}])/iu;
const TRANSFER_OBJECT_BEFORE = /(?<![\p{L}\p{N}])stock[\s-]+$/iu;
const namesTransfer = (t: string, m: RegExpExecArray) => /^transfer$/i.test(m[0]) && (TRANSFER_OBJECT_AFTER.test(t.slice(m.index + m[0].length)) || TRANSFER_OBJECT_BEFORE.test(t.slice(0, m.index)));
/** "Sign" as a field ("+/- Sign", "Debit/Credit Sign", "Sign Indicator") or the logon ("Sign In", "Sign On"), not the verb (SAP-97). */
const SIGN_FIELD_AFTER = /^\s+(?:in|on|indicator|convention|field|key|reversal|handling)(?![\p{L}\p{N}])/iu;
const SIGN_FIELD_BEFORE = /(?:\+\/-|±|(?<![\p{L}\p{N}])(?:plus\/minus|minus|plus|debit\/credit|algebraic|negative|positive))\s*$/iu;
const namesSign = (t: string, m: RegExpExecArray) => /^sign$/i.test(m[0]) && (SIGN_FIELD_AFTER.test(t.slice(m.index + m[0].length)) || SIGN_FIELD_BEFORE.test(t.slice(0, m.index)));

/**
 * "Import" as the noun of a record shown: "Import Overview" (STMS's import queues, field test 2026-12-12 F9),
 * "Import History", "Import Log". The overview of imports imports nothing; "Import", "Import Request", "Import All
 * Requests", "Import Queue" stay commits.
 */
const IMPORT_RECORD = /^\s+(?:overview|history|logs?)(?![\p{L}\p{N}])/iu;
/**
 * "Display Import Queue (F8)" (STMS's import overview, field test 2026-12-17): the queue of a system, shown. Only after a
 * display word: "Import Queue" alone stays a commit.
 */
const IMPORT_QUEUE_AFTER = /^\s+queues?(?![\p{L}\p{N}])/iu;
const IMPORT_QUEUE_BEFORE = /(?<![\p{L}\p{N}])(?:display|show)\s+$/iu;
const namesImportRecord = (t: string, m: RegExpExecArray) =>
  /^import$/i.test(m[0]) && (IMPORT_RECORD.test(t.slice(m.index + m[0].length)) || (IMPORT_QUEUE_AFTER.test(t.slice(m.index + m[0].length)) && IMPORT_QUEUE_BEFORE.test(t.slice(0, m.index))));

/**
 * "Complete" after "not be": "trace may not be complete" (ST05's popup "Trace may be incomplete", field test
 * 2026-12-17) says what is missing, as "not complete" does (NEGATION). "Complete the task?", "Is the count complete?",
 * "The count is complete" stay commits: a Yes there may complete it.
 */
const NOT_BE_BEFORE = /(?<![\p{L}\p{N}])not\s+be\s+$/iu;
const namesState = (t: string, m: RegExpExecArray) => /^complete$/i.test(m[0]) && NOT_BE_BEFORE.test(t.slice(0, m.index));

/**
 * "Create Document List" (FB03's "Document List (Create Document List/Find Documents)", Shift+F8; field test
 * 2026-12-17): it opens the selection of the document list report (RFBUEB00), which lists documents and writes
 * nothing. Only that phrase: "Create" before any other noun stays a commit.
 */
const DOCUMENT_LIST_AFTER = /^\s+document\s+list(?![\p{L}\p{N}])/iu;
const namesDocumentList = (t: string, m: RegExpExecArray) => /^create$/i.test(m[0]) && DOCUMENT_LIST_AFTER.test(t.slice(m.index + m[0].length));

/**
 * SAP-97's meanings: on a button, a menu entry or a key they name what it does ("Transfer", "Sign", "Generate"). In a
 * window title or a message line they are as often nouns ("Data Transfer Settings", "The sign of the amount is
 * negative", "Generate the list first"), so screenWords does not read them there.
 */
const CONTROL_ONLY: ReadonlySet<string> = new Set(["finalize or commit", "sign", "transfer", "generate or convert"]);

/** What a text means, if it means a commit: "save", "delete", "cancel a document"... */
export function commitWord(...texts: (string | undefined)[]): string | undefined {
  return commitIn(false, texts);
}

/**
 * commitWord for what a screen says rather than what a control is labelled: a window title or message lines, where
 * they decide whether a screen only displays or a popup is only a message. Without CONTROL_ONLY's meanings, so that a
 * noun there ("Display Data Transfer", "Sign must be + or -") does not turn a read into a write; a line that asks
 * ("Transfer the stock?") is read with all of them.
 */
export function screenCommitWord(...texts: (string | undefined)[]): string | undefined {
  for (const text of texts) {
    const means = commitIn(!/\?\s*$/.test(clean(text)), [text]);
    if (means) return means;
  }
  return undefined;
}

function commitIn(screen: boolean, texts: (string | undefined)[]): string | undefined {
  for (const text of texts) {
    for (const t of readings(text, true)) {
      for (const { means, re } of COMMIT_RE) {
        if (screen && CONTROL_ONLY.has(means)) continue;
        re.lastIndex = 0;
        for (let m = re.exec(t); m; m = re.exec(t)) if (!negated(t.slice(0, m.index), means) && !(means === "post" && namesField(t, m)) && !namesImportRecord(t, m) && !namesState(t, m) && !namesDocumentList(t, m) && !namesTransfer(t, m) && !namesSign(t, m)) return means;
      }
      if (cancelsDocument(t)) return "cancel a document";
    }
  }
  return undefined;
}

/**
 * The language of a session as a two-letter code, from what a surface reads:
 * SAP GUI's Info.Language ("EN", or SAP's one-letter "D"), Web GUI's
 * sap-language, UI5's "de-DE". Undefined when it cannot be told.
 */
export function languageCode(raw: string | undefined | null): string | undefined {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return undefined;
  const one: Record<string, string> = { e: "en", d: "de", f: "fr", s: "es", p: "pt", i: "it", n: "nl" };
  if (s.length === 1) return one[s];
  const m = /^([a-z]{2})(?:[-_][a-z0-9]+)*$/.exec(s);
  return m?.[1];
}

/** Can safe words be trusted for this logon language? Not when the language is unknown. */
export function languageCovered(raw: string | undefined | null): boolean {
  const code = languageCode(raw);
  return !!code && (SAFE_LANGUAGES as readonly string[]).includes(code);
}

/**
 * What a text means, if it is known to be safe: "back", "display", "filter"...
 * Undefined when it holds a commit word, when it holds no safe word, or when
 * the session's language is not covered by SAFE_WORDS.
 */
export function safeWord(language: string | undefined | null, ...texts: (string | undefined)[]): string | undefined {
  // A function that acts outweighs a safe word ("Show and Assign", "Exe. Check", "Print Overview"); a
  // preview's own words aside ("Print preview", "Header output preview").
  if (texts.flatMap((t) => readings(t, false, true)).some((t) => actWord(outsidePreview(t)))) return undefined;
  return safeMeaning(language, ...texts);
}

/**
 * The safe word a text holds, before any act word in it is weighed: for a
 * caller that weighs act words itself and says which one outweighed the safe
 * word (guard/safe-text.ts, Web GUI). Anyone else uses safeWord.
 */
export function safeMeaning(language: string | undefined | null, ...texts: (string | undefined)[]): string | undefined {
  if (!languageCovered(language)) return undefined;
  if (commitWord(...texts)) return undefined;
  const all = texts.flatMap((t) => readings(t));
  for (const t of all) {
    for (const { means, re } of SAFE_RE) {
      if (re.test(t)) return means;
    }
  }
  return undefined;
}

const PREVIEW_WORDS = SAFE_WORDS.filter((r) => r.means === "preview" || r.means === "print preview")
  .flatMap((r) => Object.values(r.words).flatMap((ws) => ws ?? []))
  .map((w) => escapeRe(w).replace(/ /g, "\\s+"));
/**
 * A preview with the words that may say what it previews: up to two words before it ("Print preview", "Header
 * output preview"), the start of a German compound ("Druckvorschau", "Mailvorschau"), "of" and one word after it
 * ("Vista previa de impresión").
 */
const PREVIEW_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])((?:\\p{L}+[\\s-]+){0,2})(\\p{L}*?)(?:${PREVIEW_WORDS.join("|") || "(?!)"})((?:\\s+(?:of|for|de|del|du|des|d')\\s*(?:la\\s+|l')?\\p{L}+)?)(?![\\p{L}\\p{N}])`,
  "giu",
);
/** What a preview may show without issuing it: print and output, as nouns ("Print preview", "Druckvorschau"); not a verb ("Imprimir vista previa"), mail, fax or execute. */
const PREVIEWED_RE = /^(?:print|printout|printing|output|\p{L}*(?:druck|ausgabe)|impression|sortie|édition|impresión|salida|emisión)$/iu;
/**
 * The text without its previews, the one rule of every surface: a print or output word that only says what a
 * preview shows goes with it ("Print preview", "Header output preview", "Ausgabevorschau", "Vista previa de
 * impresión"); any other word stays, to be weighed ("Email Preview", "Execute Print Preview", "Mailvorschau",
 * "Preview of Email", "Print without preview", "Preview and print").
 */
export function outsidePreview(text: string): string {
  return text.replace(PREVIEW_RE, (_m: string, before: string, prefix: string, after: string) => {
    const words = before.split(/[\s-]+/).filter(Boolean);
    while (words.length && PREVIEWED_RE.test(words[words.length - 1] ?? "")) words.pop();
    const own = prefix && !PREVIEWED_RE.test(prefix) ? prefix : "";
    const of = PREVIEWED_RE.test(after.trim().split(/[\s']+/).pop() ?? "") ? "" : after;
    return ` ${words.join(" ")} ${own} ${of} `;
  });
}

// ---- screens that only display, and functions that act --------------------------------

/**
 * The verb SAP puts in the title of a screen opened to display an object
 * ("Display Standard Order 19121: Overview", "Standardauftrag 19121
 * anzeigen: Übersicht"), and the verbs of the same screen opened to change
 * it. Only the languages SAFE_WORDS covers.
 */
const DISPLAY_TITLE_RE = wholeWords(["display", "anzeigen", "afficher", "visualizar"]);
const CHANGE_TITLE_RE = wholeWords([
  ..."change|maintain|edit|process|enter".split("|"),
  ..."ändern|pflegen|bearbeiten|erfassen".split("|"),
  ..."modifier|gérer|traiter|saisir".split("|"),
  ..."modificar|actualizar|tratar|entrar".split("|"),
]);

/**
 * A name in quotes in a title: the object the screen is about, as SM30 names a view ("Display View "Release
 * Strategies": Details", field test 2026-12-16). Its words name that object, not what the screen does.
 */
const QUOTED_NAME_RE = /"[^"]{1,80}"|“[^”]{1,80}”|„[^“”]{1,80}[“”]|«[^»]{1,80}»/gu;

/**
 * Does a window title say that the screen displays an object and does not change it? A commit word inside a quoted
 * name ("Display View "Release Strategies"") names the object; a change word anywhere still counts.
 */
export function displayTitle(language: string | undefined | null, title: string | undefined): boolean {
  if (!languageCovered(language)) return false;
  const t = clean(title);
  return DISPLAY_TITLE_RE.test(t.replace(QUOTED_NAME_RE, " ")) && !CHANGE_TITLE_RE.test(t) && !screenCommitWord(t.replace(QUOTED_NAME_RE, " "));
}

/**
 * A popup's text whose only question asks whether to display something: "Do you want to display the available trace
 * records?" (ST05's "Trace may be incomplete", field test 2026-12-17), "Möchten Sie die Sätze anzeigen?". Yes shows it.
 * No commit word anywhere in the text (a reason given beside it, "trace may not be complete", is read too), no word that
 * acts in the question, and no other question. English and German only.
 */
const DISPLAY_QUESTION_RE = /(?<![\p{L}\p{N}])(?:(?:do|would)\s+you\s+(?:want|like)\s+to\s+(?:display|show|view)(?![\p{L}\p{N}])[^?]*\?|(?:möchten|wollen)\s+sie(?![\p{L}\p{N}])[^?]*(?<![\p{L}\p{N}])(?:anzeigen|ansehen)\s*\?)/giu;
export function asksToDisplay(language: string | undefined | null, text: string | undefined): boolean {
  if (!["EN", "DE"].includes((language ?? "").trim().toUpperCase())) return false;
  const t = clean(text).replace(/\s+/g, " ");
  const questions = [...t.matchAll(DISPLAY_QUESTION_RE)].map((m) => m[0]);
  if (!questions.length || questions.length !== (t.match(/\?/g) ?? []).length) return false;
  return !commitWord(t) && !questions.some((q) => actWord(q));
}

/**
 * View maintenance's "Locked Data" popup (SM30, OVAK...; release check 0.8.2): "The data is locked by user X and can be
 * displayed only. Do you want to display locked data?" ("Die Daten sind durch Benutzer X gesperrt und können nur angezeigt
 * werden. Gesperrte Daten anzeigen?"). Another session holds the lock, so SAP offers display mode only: Yes opens the
 * data for display, No goes back. The text must say both (locked, display only), its only question must be exactly that
 * one, and no word in it may write or act. English and German only.
 */
const LOCKED_DISPLAY_RE = /(?<![\p{L}])(?:locked(?![\p{L}])[^?]*(?<![\p{L}])(?:can|may)\s+(?:only\s+)?be\s+displayed|gesperrt(?![\p{L}])[^?]*(?<![\p{L}])nur\s+angezeigt)(?![\p{L}])/iu;
const LOCKED_QUESTION_RE = /(?<![\p{L}])(?:(?:do|would)\s+you\s+(?:want|like)\s+to\s+display\s+(?:the\s+)?locked\s+data|(?:(?:möchten|wollen)\s+sie\s+(?:die\s+)?gesperrten\s+daten|gesperrte\s+daten)\s+anzeigen)\s*\?/iu;
export function locksDisplayOnly(language: string | undefined | null, text: string | undefined): boolean {
  if (!["EN", "DE"].includes((language ?? "").trim().toUpperCase())) return false;
  const t = clean(text).replace(/\s+/g, " ");
  if ((t.match(/\?/g) ?? []).length !== 1 || !LOCKED_QUESTION_RE.test(t) || !LOCKED_DISPLAY_RE.test(t)) return false;
  return !commitWord(t) && !actWord(t);
}

/**
 * The names of a release procedure's settings: "Release Groups", "Release Codes", "Release indicator", "Release
 * Strategies" (the IMG activities of purchasing's release procedure, release check 0.8.2), "Freigabestrategie". There
 * "release" is the procedure the setting belongs to, not the act. Taken out, the rest of the text is read as usual:
 * "Release Strategies and Release" still releases.
 */
const RELEASE_SETTINGS_RE = /(?<![\p{L}\p{N}])(?:release\s+(?:groups?|codes?|indicators?|strateg(?:y|ies)|classes|prerequisites?)|freigabe(?:gruppen?|codes?|kennzeichen|strategien?|klassen?|voraussetzungen?))(?![\p{L}\p{N}])/giu;
export const withoutReleaseSettings = (text: string): string => text.replace(RELEASE_SETTINGS_RE, " ");

/** Does a window title say that the screen changes an object ("Change Organization: 17300031")? Covered languages only. */
export function changeTitle(language: string | undefined | null, title: string | undefined): boolean {
  return languageCovered(language) && CHANGE_TITLE_RE.test(clean(title));
}

/**
 * Transactions that open an object to display it, in every logon language: their screens are display
 * screens whatever the title says (ME23N titles a purchase order "Standard PO 4500000061 Created by ...").
 * Some can switch to change mode in place (ME23N, BP is not listed for that reason): the surfaces still
 * require that Save is not on offer, which is what changes when they do.
 */
export const DISPLAY_TCODES: ReadonlySet<string> = new Set(
  [
    ..."XD03 XK03 FD03 FK03 VD03 MK03 MM03 VA03 VA13 VA23 VA33 VA43 VL03N VF03 VK13".split(" "),
    ..."ME23N ME33K ME33L ME53N ME13 ME03 MB03 MIR4 MMBE".split(" "),
    ..."FB03 FS03 FSS0 KS03 KA03 CS03 CA03 CR03 CO03 IW33 IW23 IE03 IL03 QA03 MSC3N SE16".split(" "),
  ],
);

/** Is this a transaction that only displays objects (DISPLAY_TCODES)? */
export function displayTransaction(tcode: string | undefined): boolean {
  return DISPLAY_TCODES.has((tcode ?? "").trim().split(/\s+/)[0]?.toUpperCase() ?? "");
}

/**
 * Does the main window say it displays an object: its title (displayTitle), or a display transaction
 * (DISPLAY_TCODES) whose title does not say it changes or writes. Only in a covered language, where the
 * surfaces can also tell a function that acts (actWord). Save not being on offer is the surfaces' check.
 */
export function displayScreen(language: string | undefined | null, title: string | undefined, tcode: string | undefined): boolean {
  if (displayTitle(language, title)) return true;
  if (!languageCovered(language) || !displayTransaction(tcode)) return false;
  return !CHANGE_TITLE_RE.test(clean(title)) && !screenCommitWord(title);
}

// ---- documents being created, before their first save --------------------------------

/**
 * Create transactions that keep the whole document in memory until Save (or
 * Hold / Park): ME21N and ME51N (program SAPLMEGUI), VA01, VA11 and VA21
 * (SAPMV45A). Each names the fields that hold the document's number once it
 * has one: a number there means the document exists in the database (ME21N's
 * "Other Purchase Order" opens a saved order in the same transaction).
 */
export const DRAFT_TCODES: ReadonlyMap<string, readonly string[]> = new Map([
  ["ME21N", ["MEPO_TOPLINE-EBELN"]],
  ["ME51N", ["MEREQ_TOPLINE-BANFN_EXT", "MEREQ_TOPLINE-BANFN"]],
  ["VA01", ["VBAK-VBELN"]],
  ["VA11", ["VBAK-VBELN"]],
  ["VA21", ["VBAK-VBELN"]],
]);

const CREATE_TITLE_RE = wholeWords(["create", "anlegen", "hinzufügen", "créer", "crear"]);

/**
 * Is the main window that of a new document, not yet saved? The transaction
 * is a DRAFT_TCODES one; its title names creating ("Create Purchase Order",
 * "Create Standard Order: Overview", "Terminauftrag anlegen: Übersicht") and
 * neither displaying nor changing (after "Other Purchase Order" ME21N titles
 * the order "Standard PO 4500000061 Change"); and none of the number fields
 * the caller read (`numbers`: field name -> value) holds a number. Only in a
 * covered language, where the title can be read.
 */
export function draftDocument(language: string | undefined | null, title: string | undefined, tcode: string | undefined, numbers: ReadonlyMap<string, string>): boolean {
  if (!languageCovered(language)) return false;
  const fields = DRAFT_TCODES.get((tcode ?? "").trim().toUpperCase());
  if (!fields) return false;
  const t = clean(title);
  if (!CREATE_TITLE_RE.test(t) || DISPLAY_TITLE_RE.test(t) || CHANGE_TITLE_RE.test(t)) return false;
  return fields.every((f) => !(numbers.get(f) ?? "").trim());
}

/**
 * What an item button of a new, unsaved document must mean to write nothing:
 * deleting, adding or copying a line, or setting a line's block flag (by
 * commitWord, or a copy word). A button whose text names none of these is
 * judged as anywhere else. The document lives only in the session's memory until Save, so
 * these change that memory and nothing else ("Copy Item" too: copying is an
 * act word elsewhere, here it adds a line); leaving the transaction throws it
 * all away. Anything else a commit word names stays a write: save, post, park
 * or hold, release, send, approve, confirm... (the surfaces keep the toolbar's
 * Save, Hold and Park out of the rule by place as well).
 */
const DRAFT_EDITS: ReadonlySet<string> = new Set(["delete", "create", "lock or unlock"]);
/** "Copy" acts beyond the screen elsewhere (actWord); copying a line of an unsaved document only adds a line to it. */
const COPY_RE = /(?<![\p{L}\p{N}])(copy|copies|kopieren|kopiert|copier|copie|copiar|copia)(?![\p{L}\p{N}])/giu;
export function draftEdit(text: string): boolean {
  const t = clean(text);
  const means = commitWord(t);
  // Any other commit word beside the line edit is that commit ("Delete and Sign", "Create and Finalize").
  if (means !== undefined && commitBesides([...DRAFT_EDITS], t)) return false;
  COPY_RE.lastIndex = 0;
  const copies = COPY_RE.test(t);
  COPY_RE.lastIndex = 0;
  // Only what the text names as a line edit: a function the server does not know stays unknown, also here.
  if (means === undefined ? !copies : !DRAFT_EDITS.has(means)) return false;
  return !actWord(t.replace(COPY_RE, " "));
}

/**
 * A popup's question that asks only whether to delete lines of the document
 * ("Do you really want to delete the item?", "Position löschen?"): its
 * meaning is deleting (commitWord) and it names an item, a line or a schedule
 * line. Over a new, unsaved document (draftDocument) the answer changes only
 * that document. A question about anything else (a template, a variant, a
 * layout: objects that are saved on their own) is not this.
 */
const LINE_RE = wholeWords([
  ..."item|items|line|lines|line item|line items|schedule line|schedule lines".split("|"),
  ..."position|positionen|zeile|zeilen|einteilung|einteilungen".split("|"),
  ..."poste|postes|ligne|lignes|échéance|échéances".split("|"),
  ..."posición|posiciones|línea|líneas|reparto|repartos".split("|"),
]);
export function deletesLines(language: string | undefined | null, question: string | undefined): boolean {
  if (!languageCovered(language)) return false;
  const t = clean(question);
  return commitWord(t) === "delete" && LINE_RE.test(t) && !actWord(t);
}

/**
 * Buttons of the sales document and purchasing document screens that only
 * move to another view of the document or of its items, or select lines, by
 * program and SAP name (the id's last part without its type prefix: btnBT_PEIN
 * -> BT_PEIN). They write nothing in create, change or display mode. Taken
 * from live screens (2026-11-23): VA01/VA03 item buttons (Item conditions,
 * Schedule lines for item, Position) and ME21N's item area (Choose PO Item,
 * select, sort, filter, collapse, previous and next item, document flow).
 */
export const ITEM_VIEW_BUTTONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["SAPMV45A", new Set(["BT_PKON", "BT_PEIN", "BT_POPO"])],
  ["SAPLMEGUI", new Set(["DETAIL", "SELECT_ALL", "DESELECT_ALL", "SELECTBLOCK", "SORTUP", "SORTDOWN", "EDITFILTER", "UNDOFILTER", "DYN_4000-BUTTON", "%#AUTOTEXT001", "%#AUTOTEXT002", "EXT_DOC_FLOW"])],
]);

/** Is this button (its program and SAP name) one of ITEM_VIEW_BUTTONS, and does its text say nothing that writes or acts? */
export function itemViewButton(program: string | undefined, name: string, text: string): boolean {
  const names = ITEM_VIEW_BUTTONS.get((program ?? "").trim().toUpperCase());
  return !!names?.has(name) && !commitWord(text) && !actWord(text);
}

/**
 * The data views of the customer and vendor master (XD01-XD03, XK01-XK03, FD0x, FK0x: programs SAPMF02D and SAPMF02K),
 * by the whole label of their application toolbar's buttons: "General Data", "Company Code Data (Ctrl+F2)", "Sales
 * Area Data (Ctrl+F3)", "Purchasing Data". Each moves to that view of the same master record in the mode the
 * transaction is in; nothing is saved but by Save (field test 2026-12-16: XD02's "Company Code Data"). Web GUI takes
 * them by their twin in the Goto menu; SAP GUI does not read the menus, so by program and label here.
 */
const MASTER_VIEW_PROGRAMS: ReadonlySet<string> = new Set(["SAPMF02D", "SAPMF02K"]);
const MASTER_VIEW_RE =
  /^(?:general data|company code data|sales area data|purchasing data|allgemeine daten|buchungskreisdaten|vertriebsbereichsdaten|einkaufsdaten|données générales|données société|données zone de vente|données achats|datos generales|datos de sociedad|datos de área de ventas|datos de compras)$/iu;
/** Is this a data view button of the customer or vendor master (MASTER_VIEW_RE), by its program and its words (no key)? */
export function masterViewButton(program: string | undefined, ...words: (string | undefined)[]): boolean {
  if (!MASTER_VIEW_PROGRAMS.has((program ?? "").trim().toUpperCase())) return false;
  const given = words.map((w) => clean(w)).filter(Boolean);
  return given.length > 0 && given.every((w) => MASTER_VIEW_RE.test(w));
}

/**
 * Buttons of SAP's own transactions that only load or select what the screen shows, by program and SAP name, whose
 * words alone ("Execute", "Start") read as a function that acts (field test 2026-12-13, F9 residue):
 * - SAPLMIGO MIGO_OK_GO, "Execute" beside MIGO's reference document: it takes the action and the document of the
 *   first line into the screen, as Enter does there (MIGO's Enter is "Execute (Enter)"). It posts nothing: Post,
 *   Check and Hold are buttons of their own, judged by their words.
 * - RSSHOWRABAX STARTSEL, TODAY, YESTERD (ST22): "Start" lists the runtime errors its own selection selects, "Today"
 *   and "Yesterday" those of that day. A runtime error changes only by Keep or Release, functions of the list.
 * Their texts are still read: a commit word, or a word that acts besides Execute and Start, wins.
 */
export const SELECT_BUTTONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["SAPLMIGO", new Set(["MIGO_OK_GO"])],
  ["RSSHOWRABAX", new Set(["STARTSEL", "TODAY", "YESTERD"])],
]);
/** Execute and Start, the words SELECT_BUTTONS excuse: any other word that acts still counts. */
const SELECT_EXCUSED = /(?<![\p{L}\p{N}])(?:execute|exec\.?|start|ausführen|ausf\.?|starten|exécuter|exéc\.?|lancer|démarrer|ejecutar|ejec\.?|iniciar)(?![\p{L}\p{N}])/giu;
/** Is this button (its program and SAP name) one of SELECT_BUTTONS, and do its texts say nothing that writes or acts besides Execute or Start? */
export function selectButton(program: string | undefined, name: string, ...texts: (string | undefined)[]): boolean {
  const names = SELECT_BUTTONS.get((program ?? "").trim().toUpperCase());
  return !!names?.has(name) && !commitWord(...texts) && !actWord(...texts.map((t) => clean(t).replace(SELECT_EXCUSED, " ")));
}

/**
 * Buttons of a monitor's initial screen that each open the monitor's selection screen for one kind of list, by program
 * and SAP name: VL06O's (WS_DELIVERY_MONITOR) "For Checking", "For Picking", "For Goods Issue", "List Outbound
 * Deliveries"... (field test 2026-12-15). They write nothing: the selection screen's Execute lists the deliveries, and
 * the list's own functions (Post Goods Issue, Create Transfer Order) are judged there by their words. Their texts are
 * read for a commit word only: "Goods Issue", "sortie", "salida" name the deliveries, not output to issue.
 */
export const MONITOR_BUTTONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([["WS_DELIVERY_MONITOR", new Set(["BUTTON1", "BUTTON2", "BUTTON3", "BUTTON4", "BUTTON5", "BUTTON6", "BUTTON12", "BUTTON13"])]]);
/** Is this button (its program and SAP name) one of MONITOR_BUTTONS, with no text that writes? */
export function monitorButton(program: string | undefined, name: string, ...texts: (string | undefined)[]): boolean {
  return !!MONITOR_BUTTONS.get((program ?? "").trim().toUpperCase())?.has(name) && !commitWord(...texts);
}

/**
 * Buttons of SAP's own initial screens that go to another transaction, by program and SAP name, with that transaction:
 * SQVI's "SAP Query" (SAPMS38R SQ01) opens SQ01's initial screen (field test 2026-12-17). That screen is judged again,
 * as after "/nSQ01". Their texts are read for a commit word or a word that acts.
 */
export const TRANSACTION_BUTTONS: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([["SAPMS38R", new Map([["SQ01", "SQ01"]])]]);
/** The transaction this button (its program and SAP name) goes to, if it is one of TRANSACTION_BUTTONS and its texts say nothing that writes or acts. */
export function transactionButton(program: string | undefined, name: string, ...texts: (string | undefined)[]): string | undefined {
  const tcode = TRANSACTION_BUTTONS.get((program ?? "").trim().toUpperCase())?.get(name);
  return tcode && !commitWord(...texts) && !actWord(...texts) ? tcode : undefined;
}

/**
 * Buttons of a toolbar control (GuiToolbarControl) of SAP's own transactions that only open an object to work on, by
 * program and function code (field test 2026-12-14): CJ20N's "Open" (SAPLCNPB_M OPEN) asks which project, WBS element
 * or network to open, and loads it into the Project Builder. Opening it locks it at most, as a key entered on a change
 * transaction's initial screen does; nothing is saved but by Save. "Open" is no safe word elsewhere ("Open Period").
 */
export const OPEN_BUTTONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([["SAPLCNPB_M", new Set(["OPEN"])]]);
/** Is this toolbar button (its program and function code) one of OPEN_BUTTONS, with no text that writes or acts? */
export function opensObject(program: string | undefined, code: string | undefined, ...texts: (string | undefined)[]): boolean {
  const codes = OPEN_BUTTONS.get((program ?? "").trim().toUpperCase());
  return !!code && !!codes?.has(code.trim().toUpperCase()) && !commitWord(...texts) && !actWord(...texts);
}

/**
 * Output fields of SAP's own popups that say what the object shown is, by program and SAP name: the status line of
 * FB03's "Document Header" (SAPMF05L RF05L-ANZST), which reads "Posting Not in Leading Ledger" on a document of a
 * non-leading ledger group (field tests 2026-12-22 and 2026-12-23, SAP-219). Its words name the document, not what
 * the popup's Enter does: where a popup's texts are read for a question (each surface's displayPopupEnter), this
 * field is left out. Every other text of the popup is still read.
 */
export const STATUS_FIELDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([["SAPMF05L", new Set(["RF05L-ANZST"])]]);
/** Is this field (its program and SAP name) one of STATUS_FIELDS? */
export function statusField(program: string | undefined, name: string): boolean {
  return !!STATUS_FIELDS.get((program ?? "").trim().toUpperCase())?.has(name);
}

/**
 * A popup's title that says it displays (displayTitle) and names no function that acts: SE09's "Display..." (Display
 * Individually), XD03's and VD03's "Customer Display: Initial Screen". What the popup leads to is a display.
 */
export function displayPopupTitle(language: string | undefined | null, title: string | undefined): boolean {
  return displayTitle(language, title) && !actWord(title);
}

/**
 * A button of a filter, sort or condition dialog that takes a criterion out of the view: "Remove filter
 * criterion (F6)" (ALV's Filter dialog), "Delete Sort Criterion", Fiori's "Remove Condition" in a value
 * help. "Remove" is a commit word, but here it only changes which rows the list shows. The text must mean
 * deleting and nothing else (commitWord), name a criterion, and name no function that acts. The surfaces
 * use it only inside such a dialog, never on a screen's own toolbar (where "Remove Condition" can delete
 * a pricing condition of an order).
 */
const VIEW_CRITERION_RE = wholeWords([
  ..."filter|filters|filter criterion|filter criteria|sort criterion|sort criteria|sorting|condition|conditions|criterion|criteria".split("|"),
  ..."filterkriterium|filterkriterien|sortierkriterium|sortierkriterien|sortierung|bedingung|bedingungen|kriterium|kriterien".split("|"),
  ..."filtre|filtres|critère|critères|critère de tri|condition|conditions".split("|"),
  ..."filtro|filtros|criterio|criterios|criterio de clasificación|condición|condiciones".split("|"),
]);
export function removesViewCriterion(language: string | undefined | null, text: string | undefined): boolean {
  if (!languageCovered(language)) return false;
  const t = clean(text).replace(/\([^()]*\)\s*$/, "");
  return commitWord(t) === "delete" && VIEW_CRITERION_RE.test(t) && !actWord(t);
}

/**
 * The popup that chooses a selection option for a field (F2 on a selection field: "Define Selection Options", in
 * ALV's filter values too): its Enter ("Copy") puts the chosen option (=, >, <, ...) into the field and nothing
 * else. Bench REP-07 (gate 2026-12-07 P4): its "Copy (Enter)" was refused with writes off. Its Delete Row stays a
 * commit word; a title that also names a commit word is not this popup.
 */
const OPTION_DIALOG_RE =
  /^(?:(?:define|maintain|choose|select)\s+)?selection\s+options?$|^selektionsoptionen(?:\s+(?:festlegen|pflegen|auswählen|wählen))?$|^(?:(?:définir|choisir)\s+(?:les\s+)?)?options?\s+de\s+sélection$|^(?:(?:definir|seleccionar)\s+)?opciones\s+de\s+selección$/iu;
export function optionDialog(language: string | undefined | null, title: string | undefined): boolean {
  if (!languageCovered(language) || screenCommitWord(title)) return false;
  return OPTION_DIALOG_RE.test(clean(title));
}

/** Is a popup's title that of a dialog that only changes how a list looks: filter, sort, layout (not saving one)? */
export function viewDialog(language: string | undefined | null, title: string | undefined): boolean {
  if (screenCommitWord(title)) return false;
  const means = safeWord(language, title);
  return means === "filter" || means === "sort" || means === "list layout";
}

/**
 * SAP's own ALV list programs: the full-screen grid (SAPLSLVC_FULLSCREEN) and the classic list (SAPLKKBL). Every
 * report that shows its list through ALV (REUSE_ALV_GRID_DISPLAY...) is on them, a Z report too, and its own buttons
 * share the application toolbar with ALV's standard functions. So the program says only that ALV's functions may be
 * there; the words must be ALV's own names for them (ALV_TOTALS_RE), never a word a report may give its own button.
 */
const ALV_PROGRAMS: ReadonlySet<string> = new Set(["SAPLSLVC_FULLSCREEN", "SAPLKKBL"]);
/**
 * ALV's standard texts for its totals functions (&UMC "Add Up Values", &SUM "Subtotals..."), and their translations.
 * Not a bare "Total", "Totals" or "Summe": a report's own button may carry those and do anything. Where a surface
 * shows the function code (&UMC, &SUM in a grid's toolbar), the code decides (SAFE_CODES), not these words.
 */
const ALV_TOTALS_RE = /^(?:add up values|subtotals|summieren|zwischensummen|totaliser|sous-totaux|totalizar|subtotales)$/iu;
/**
 * A function of the application toolbar of an ALV list that is ALV's own totals function, by its standard text on a
 * screen of ALV's own program. Bench INV-06 (MB51): "Add Up Values (Shift+F7)" was refused with writes off. The
 * leftover: a report's own button given exactly ALV's text ("Add Up Values") is taken for ALV's.
 */
export function alvTotals(program: string | undefined, text: string | undefined): boolean {
  if (!ALV_PROGRAMS.has((program ?? "").trim().toUpperCase())) return false;
  const t = clean(text).replace(/\([^()]*\)\s*$/, "").replace(/\.\.\.|…/g, "").trim();
  return ALV_TOTALS_RE.test(t);
}

/**
 * Report transactions whose list only displays what was selected, with no function of their own that writes:
 * MB51 lists material documents (RM07DOCS). Its buttons that name a document open that document to display it.
 */
const DISPLAY_LISTS: ReadonlySet<string> = new Set(["MB51"]);
const DOCUMENT_KEY_RE = /^(?:material|accounting|purchasing|purchase order|sales|billing|financial)?\s*(?:document|doc\.)$/iu;
/**
 * A button of a display list (DISPLAY_LISTS) that names only the document of the chosen line: "Material
 * Document (Ctrl+Shift+F7)", "Accounting Document" in MB51. Bench INV-06: refused with writes off.
 */
export function documentKey(tcode: string | undefined, text: string | undefined): boolean {
  if (!DISPLAY_LISTS.has((tcode ?? "").trim().split(/\s+/)[0]?.toUpperCase() ?? "")) return false;
  const t = clean(text).replace(/\([^()]*\)\s*$/, "").trim();
  return DOCUMENT_KEY_RE.test(t) && !commitWord(t) && !actWord(t);
}

/**
 * Does a button's text name something it only shows, whatever noun follows:
 * "Display deletion log", "Show reversal document", "Löschprotokoll
 * anzeigen"? The display verb opens it (at the start; German at the end), and
 * nothing joins a second function (JOINED_RE: "Display and release", "Display
 * order/delete", "Display, save"). There a commit word is the name of what is shown. Trusted only in a covered language, and used
 * only on a screen that only displays (the surfaces' isDisplayScreen).
 */
export const SHOW_FIRST_RE = /^(?:display|show|view|afficher|visualiser|visualizar|mostrar|ver)\s+\p{L}/iu;
export const SHOW_LAST_RE = /\s(?:anzeigen|ansehen)$/iu;
/** A word or sign that joins a second function to the first ("and", "or", "then", "with", "&", "+", "/", ",", ";"), anywhere. */
export const JOINED_RE = /(?<![\p{L}\p{N}])(?:and|und|et|y|e|or|oder|ou|o|then|dann|with|mit|avec|con)(?![\p{L}\p{N}])|[&+/,;]/iu;
/** A key combination, whose "+" joins nothing: "Ctrl+F5", "Shift+F5", "Strg+Umsch+S". Not "Ctrl+Delete". */
const KEY_COMBO_RE = /(?<![\p{L}\p{N}])(?:(?:ctrl|control|strg|shift|umschalt|umsch|maj|mayús|mayus|alt)\s*\+\s*)+(?:f(?:[1-9]|1\d|2[0-4])|enter|return|escape|esc|tab|space|[a-z0-9])(?![\p{L}\p{N}])/giu;
/** Ctrl+S saves: never taken out as a mere key. */
const SAVE_COMBO_RE = /^(?:ctrl|control|strg)\s*\+\s*s$/iu;
/** One capital letter on each side of a "/": an abbreviation ("G/L", "A/R", "P/L"), not two functions. */
const LETTERS_TERM_RE = /(?<![\p{L}\p{N}])\p{Lu}\/\p{Lu}(?![\p{L}\p{N}])/gu;
/** Two states of one switch ("Full Screen On/Off", "Anzeige ein/aus"), not two functions. */
const ON_OFF_RE = /(?<![\p{L}\p{N}])(?:on\/off|off\/on|ein\/aus|an\/aus)(?![\p{L}\p{N}])/giu;
/**
 * A text without the "/" and "+" that join nothing, so that only real joins are left: a key combination is taken
 * out ("Ctrl+F5"; not Ctrl+S, which saves), and "G/L", "A/R", "On/Off" lose their "/". For the join checks only:
 * commit and act words are read in the whole text.
 */
export function withoutTerms(text: string): string {
  return text
    .replace(KEY_COMBO_RE, (k) => (SAVE_COMBO_RE.test(k) ? k : " "))
    .replace(LETTERS_TERM_RE, (t) => t.replace("/", ""))
    .replace(ON_OFF_RE, (t) => t.replace("/", ""));
}
export function showsOnly(language: string | undefined | null, text: string | undefined): boolean {
  if (!languageCovered(language)) return false;
  // Its keys and terms are left out ("... Ctrl+F5", "(Shift+F5)  (behind \">>\")", "G/L"): they join nothing (withoutTerms).
  const keyless = (s: string) => withoutTerms(s).replace(/\(\s*\)/g, " ").replace(/\s+/g, " ").trim();
  // SAP's "&" is a mnemonic or joins two functions ("Display order&post"): a join in any reading counts.
  if (JOINED_RE.test(keyless(spaced(text)).replace(/&&/g, "").replace(/\([^()]*\)\s*$/, ""))) return false;
  // A shortcut or a tooltip at the end ("(Shift+F5)") is left out, unless one names a commit ("Display log (Delete)",
  // also before a Web GUI note: "Display log (Delete)  (behind \">>\")").
  if ([...clean(text).matchAll(/\(([^()]*)\)/g)].some((m) => commitWord(m[1]))) return false;
  const t = keyless(clean(text))
    .replace(/\([^()]*\)\s*$/, "")
    .replace(/\.\.\.|…/g, "")
    .trim();
  return (SHOW_FIRST_RE.test(t) || SHOW_LAST_RE.test(t)) && !JOINED_RE.test(t) && !actWord(t);
}

/**
 * Words for functions that do something beyond the screen without being a
 * commit word: printing and issuing output, running or scheduling a program,
 * starting a workflow, mass processing, closing a period, assigning or
 * distributing work (to an agent, a processor). They are not
 * commits on their own ("Process" on an entry screen only goes on), but
 * where a rule lets unknown functions run because the screen only displays,
 * a function named like this is held back. German is matched inside
 * compounds ("Nachrichtenausgabe"); the others from the start of a word.
 */
const ACT_WORDS: Record<SafeLanguage, string> = {
  en: "debug\\p{L}*|bc[- ]?sets?:\\s*(?:everything|all)|(?:everything|all|selected\\s+\\p{L}+)\\s+(?:in|into)\\s+(?:an?\\s+)?bc[- ]?sets?|add\\s+to\\s+(?:an?\\s+)?bc[- ]?sets?|de-?allocate|register\\s+documents?|change\\s+options?|add\\s+to\\s+pool\\p{L}*|navigation\\s+index|clean\\s*-?up|print\\p{L}*|output|issu\\p{L}*|execut\\p{L}*|exec\\.?|exe\\.?|runs?|(?:re)?start\\p{L}*|process\\p{L}*|repeat\\p{L}*|(?:re-?)?generat\\p{L}*|transfer\\p{L}*|copy|copies|trigger\\p{L}*|mass|background|batch input|jobs?|e?-?mail\\p{L}*|fax|workflow\\p{L}*|archiv\\p{L}*|reorgani[sz]\\p{L}*|convert\\p{L}*|clos\\p{L}* period|period-end|subscri\\p{L}*|(?:re)?assigns?|distribute|distributes",
  de: "alles\\s+in\\s+(?:ein\\s+)?bc-?sets?|zu(?:m)?\\s+transportauftrag|zuordnung\\s+aufheben|dokument\\s+registrier\\p{L}*|option\\s+ändern|in\\s+(?:den\\s+)?pool\\p{L}*|\\p{L}*(debug|bereinig|aufräum|navigationsindex|druck|ausgabe|ausgeben|ausführ(?!lich)|starten|verarbeit|wiederhol|generier|übertrag|umbuch|kopier|einplan|auslös|massen|hintergrund|batch-input|job|mail|fax|workflow|archivier|reorganis|abschluss|verschieben|umsetz|abonnier|zuordnen|zuweisen|verteilen)\\p{L}*|ausf\\.?",
  fr: "débog\\p{L}*|inclure\\s+dans\\s+(?:l'|un\\s+)?ordre|tout\\s+dans\\s+(?:un\\s+)?bc[- ]?sets?|nettoy\\p{L}*|désaffect\\p{L}*|modifier\\s+(?:l'|les\\s+)?options?|index\\s+de\\s+navigation|pool\\s+des\\s+objets\\s+inactifs|imprim\\p{L}*|impression|sortie|édit\\p{L}*|exécut\\p{L}*|exéc\\.?|lancer|lancement|(?:re)?démarr\\p{L}*|trait\\p{L}*|répét\\p{L}*|(?:ré)?générer|(?:ré)?génération|transf\\p{L}*|copier|copie|planifi\\p{L}*|déclench\\p{L}*|masse|arrière-plan|batch input|jobs?|e?-?mail\\p{L}*|télécopie|workflow|archiv\\p{L}*|clôtur\\p{L}*|(?:ré)?affecter|(?:ré)?attribuer|distribuer|répartir",
  es: "depur\\p{L}*|resetear|incluir\\s+en\\s+(?:la\\s+|una\\s+)?orden|pool\\s+de\\s+objetos|todo\\s+en\\s+(?:un\\s+)?bc[- ]?sets?|limpi\\p{L}*|desasign\\p{L}*|registrar\\s+documentos?|modificar\\s+opci\\p{L}*|índice\\s+de\\s+navegación|imprim\\p{L}*|impresión|salida|emit\\p{L}*|emisión|ejecut\\p{L}*|ejec\\.?|(?:re)?iniciar|inicio|proces\\p{L}*|tratamiento|repet\\p{L}*|(?:re)?generar|(?:re)?generación|transf\\p{L}*|traslad\\p{L}*|copiar|copia|planificar|programar|desencaden\\p{L}*|masiv\\p{L}*|fondo|batch input|jobs?|e?-?mail\\p{L}*|fax|workflow|archiv\\p{L}*|cierre|(?:re)?asignar|distribuir|repartir",
};
const ACT_RE = new RegExp(`(?<![\\p{L}\\p{N}])(${Object.values(ACT_WORDS).join("|")})(?![\\p{L}\\p{N}])`, "iu");

/**
 * "Job" names a scheduled program, an act word ("Schedule Job", "Job Wizard", "Jobs"). In a label that only names a
 * record of jobs shown it is that record's noun: "Job Selection", "Extended Job Selection", "Job Overview: All Jobs",
 * "Job details", "Display Job Log" (SM36, SM37, field test 2026-12-12 F9), "Jobübersicht", "Jobauswahl", SM36's tooltip
 * "A list of all your jobs" (field test 2026-12-16). Those open a
 * selection or a list of jobs and run none. Only as the whole label: any other word left beside the record ("Stop job
 * details", "Kill all jobs", "Release Job Selection") keeps "job" as the act word, since English has no other word
 * for what is done to a job.
 */
const JOB_RECORD_RE = /(?<![\p{L}\p{N}])(?:(?:a\s+)?list\s+of\s+(?:all\s+)?(?:your|my|own)\s+jobs|(?:all|own|my)\s+jobs|jobs?\s+(?:selection|overview|details?|logs?|list|monitor))(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])job(?:übersicht|auswahl|details?|protokoll|liste)(?![\p{L}\p{N}])/giu;
/** What may stand beside a record of jobs in a label that only shows it: a display word, a key and punctuation. */
const JOB_RECORD_REST = /^(?:extended|erweiterte|simple|einfache|display|show|view|anzeigen|ctrl|strg|shift|umsch|umschalt|alt|f\d{1,2})$/iu;
const withoutJobRecords = (t: string): string => {
  const rest = t.replace(/\s+/g, " ").replace(JOB_RECORD_RE, " ");
  if (rest === t.replace(/\s+/g, " ")) return t;
  const words = rest.split(/[\s.…:,;()[\]+\-]+/u).filter(Boolean);
  return words.every((w) => JOB_RECORD_REST.test(w)) ? rest : t;
};

/**
 * A label that is one of the whole labels of SAFE_WORDS (WHOLE_LABEL), a key at its end aside: "Active Work Processes
 * Only (Shift+F1)". Each was chosen as a whole, so a word in it that acts elsewhere ("processes") names what is shown.
 */
const WHOLE_SAFE_LABEL = new RegExp(
  `^(?:${SAFE_WORDS.filter((r) => WHOLE_LABEL.has(r.means))
    .flatMap((r) => Object.values(r.words).flat())
    .map((w) => escapeRe(w).replace(/ /g, "\\s+"))
    .join("|")})[\\s.!?:,…]*(?:\\(\\s*(?:(?:ctrl|strg|shift|umsch|alt)\\s*\\+\\s*)*f\\d{1,2}\\s*\\))?\\s*$`,
  "iu",
);

/** Does a text name a function that acts beyond the screen (print, issue output, run, schedule...)? The word, or undefined. */
export function actWord(...texts: (string | undefined)[]): string | undefined {
  for (const text of texts) {
    for (const r of readings(text, false, true)) {
      if (WHOLE_SAFE_LABEL.test(r)) continue;
      const t = withoutJobRecords(r);
      const m = ACT_RE.exec(t);
      if (m) return m[0].toLowerCase();
    }
  }
  return undefined;
}

/** Words in the title of a report that say it lists or shows: "Material Document List", "Vendor Line Item Display". */
const LIST_RE = wholeWords([
  ..."display|list|lists|overview|report|analysis|log|logs|monitor|information|statistics|evaluation".split("|"),
  ..."anzeigen|anzeige|liste|übersicht|bericht|auswertung|analyse|protokoll|information|statistik".split("|"),
  ..."afficher|affichage|synthèse|rapport|journal|statistiques".split("|"),
  ..."visualizar|visualización|lista|resumen|informe|análisis|estadística".split("|"),
]);

/** Does the title of a report say that it lists or shows something? */
export function listTitle(title: string | undefined): boolean {
  return LIST_RE.test(clean(title));
}

/**
 * A report that can update the database usually has a switch for it on its
 * selection screen: a "Test Run" box (ticked: nothing is written), or an
 * "Update Run" choice. They are known by their label, in the languages of
 * COMMIT_WORDS (a negation turns them round: "No Test Run"), and by the name of the parameter in their id (TESTRUN,
 * P_TEST, X_TESTL, P_SIMU; ECHTL, P_UPDATE, P_PROD), which is the same in every
 * logon language. PROD is a whole part of the name: COOIS's SELECT_PRODORDS
 * selects production orders.
 */
const TEST_RUN_RE =
  /(?<!\p{L})(test\s?run|test\s?mode|test\s?only|trial run|dry run|simul|testlauf|testmodus|exécution (de |du )?test|mode (de )?test|ejecución de (test|prueba)|modo (de )?(test|prueba)|execução de teste|modo de teste|esecuzione (di )?test|proefrun)/iu;
const UPDATE_RUN_RE =
  /(?<!\p{L})(update run|production run|productive run|live run|real run|update (the )?database|echtlauf|produktivlauf|verbuchungslauf|exécution réelle|mode réel|ejecución real|modo real|execução (real|produtiva)|esecuzione (reale|produttiva)|productierun)/iu;
const TEST_RUN_ID_RE = /(?:^|_)X?(TEST|SIMU)/i;
const UPDATE_RUN_ID_RE = /(?:^|_)X?(ECHT|UPDAT|PROD(?:UKTIV|UCTIVE|RUN|LAUF)?(?:$|_))/i;
/** The rest of the test words TEST_RUN_RE finds the start of: "simul" -> "simulation run", "Test Runs". */
const TEST_TAIL = "(?:(?:at(?:e|ion|ions|ie|ing)|ations?(?:lauf|modus)|er|ier(?:en|t)|ieren|ación|aciones|ar|ação|azione|are|eren|atielauf)(?:\\s+(?:run|mode))?|s)?";
/** Small words beside a negation or the test words: articles, prepositions, "mode". */
const SMALL = "(?:an?|any|the|in|as|im|den|dem|der|die|das|als|zum|de|du|des|le|la|les|une?|en|mod[eo]|el|los|las|una|uno|o|os|uma?|em|il|lo|di|per|het|een)\\s+|[dl]['’]\\s*";
/** Running, between a negation and the test words, with the report it runs: "Do not run (the report) in test mode", "Kein Lauf im Testmodus". */
const RUNS_IT = `(?:run|execute|execution|perform|carry\\s+out|start|launch|lauf|ausführ(?:en|ung)|durchführ(?:en|ung)|starten|exécut(?:er|ion)|lancer|effectuer|réaliser|ejecutar|ejecución|lanzar|iniciar|realizar|executar|execução|eseguire|esecuzione|avviare|uitvoeren)[\\s:-]+(?:${SMALL})*(?:(?:report|program|programme?|bericht|programm|rapport|informe|programa|it|this)\\s+(?:${SMALL})*)?`;
/** A negation right before the test words, a run and one word of emphasis aside: "No", "Without a", "No real", "Kein echter", "Deactivate the", "Do not run in". */
const NO_TEST = `(?:no|not|non|never|without|skip|omit|suppress|deactivate|disable|(?:switch|turn)\\s+off|don['’]?t|ohne|nicht|nie|niemals|kein(?:e|en|em|er)?|deaktivieren?|unterdrücken?|sans|pas|jamais|aucune?|désactiver|supprimer|omettre|sin|nunca|jamás|ningun[ao]?|ningún|desactivar|suprimir|omitir|sem|não|nenhuma?|desativar|senza|nessuna?|disattivare|disattiva|omettere|mai|zonder|geen|niet|nooit|deactiveren|deactiveer)[\\s:-]+(?:${SMALL})*(?:${RUNS_IT})?(?:(?:real|actual|echte[mnrs]?|vraie?|véritable|verdader[oa]|vero|vera)\\s+)?`;
/** Words after the test words that say they are off: "off", "is disabled", "inactive", "nicht aktiv", "deaktivieren". */
const TEST_OFF =
  "(?:(?:is|ist|est|está|è)\\s+)?(?:off|inactive|not\\s+(?:active|run|executed|performed|carried\\s+out)|nicht\\s+(?:ausführen|durchführen|starten|ausgeführt|durchgeführt)|(?:do\\s+)?not\\s+(?:execute|perform|start)|(?:ne\\s+)?pas\\s+(?:exécuter|lancer)|no\\s+ejecutar|disabled?|deactivated?|aus|inaktiv|nicht\\s+aktiv|ausschalten|ausgeschaltet|abschalten|abgeschaltet|deaktivier(?:en|t)|unterdrücken|auslassen|weglassen|überspringen|inacti(?:f|ve)|désactivée?|désactiver|inactiv[ao]|desactivad[ao]|desactivar|inativ[ao]|desativad[ao]|desativar|inattiv[ao]|disattivat[ao]|disattivare|uit|uitgeschakeld|uitschakelen|deactiveren)";
/** The whole label turns the test words round: "No Test Run", "Execute without test run", "Ohne Testlauf", "Do not simulate". */
const NO_TEST_BEFORE_RE = new RegExp(`^[^\\p{L}\\p{N}]*(?:(?:do|please|bitte|ne|execute|run|ausführen|exécuter|lancer|ejecutar)\\s+)?${NO_TEST}$`, "iu");
const TEST_END_RE = new RegExp(`^${TEST_TAIL}[\\s.:]*$`, "iu");
/** "Test run off", "Test run: off", "Switch test run off", "Testlauf deaktivieren". */
const TEST_START_RE = new RegExp(`^[^\\p{L}\\p{N}]*(?:(?:switch|turn)\\s+)?(?:${SMALL})*$`, "iu");
const TEST_OFF_AFTER_RE = new RegExp(`^${TEST_TAIL}[\\s:=]+${TEST_OFF}[\\s.]*$`, "iu");
/** A negation or an off word at the test words, in a label that says more or says it another way: "Send mail (not in test mode)", "Test run: no". */
const NO_TEST_NEAR_RE = new RegExp(`(?<![\\p{L}\\p{N}])${NO_TEST}$`, "iu");
/** ...and that say it is not wanted or is left out: "is not required", "umgehen". */
const NOT_WANTED =
  "(?:(?:is|was|ist|wird|est|está|è)\\s+)?(?:not|nicht|non|no|não|niet)\\s+(?:required|requested|needed|necessary|wanted|selected|chosen|set|ticked|possible|erforderlich|nötig|notwendig|gewünscht|gewählt|ausgewählt|markiert|möglich|requise?|nécessaire|souhaitée?|sélectionnée?|requerid[oa]|necesari[oa]|desead[oa]|seleccionad[oa])|(?:(?:is|ist)\\s+)?(?:no\\s+longer|nicht\\s+mehr)\\s+(?:active|aktiv)|umgehen|übergehen|abbrechen|beenden|verlassen";
const TEST_OFF_NEAR_RE = new RegExp(`^${TEST_TAIL}(?:[\\s:=,(–-]+(?:${TEST_OFF}|${NOT_WANTED}|no|nein|non|não|nee)|\\s*[:=(]\\s*[n0])[\\s.)]*$`, "iu");
/** A label that leaves the test run out or only says there was none before: "Bypass test run", "Exit test mode", "Update instead of test run", "Without prior test run". */
const LEAVES_TEST_RE = new RegExp(
  `^[^\\p{L}\\p{N}]*(?:please\\s+)?(?:bypass|cancel|exit|leave|end|stop|quit|avoid|ignore|prevent|deselect|quitter|annuler|ignorer|contourner|salir|cancelar|evitar|ignorar)\\s+(?:${SMALL})*$|(?<![\\p{L}\\p{N}])(?:no|not|without|ohne|nicht|kein(?:e|en|em|er)?|sans|sin)\\s+(?:${SMALL})*(?:longer|more|any\\s+more|prior|previous|preceding|mehr|länger|vorherige[nrsm]?|vorige[nrsm]?|previ[oa])\\s+(?:${SMALL})*$|(?<![\\p{L}\\p{N}])(?:instead\\s+of|rather\\s+than|(?:an)?statt|anstelle|au\\s+lieu|hors|en\\s+(?:lugar|vez)\\s+de)\\s+(?:(?:von|eines?|einer)\\s+)?(?:${SMALL})*$`,
  "iu",
);
/** A run that is not to be done and up to five words more before the test words: "Do not run postings in test mode". */
const NOT_RUN_RE =
  /(?<![\p{L}\p{N}])(?:not|don['’]?t|never|pas|jamais|no(?!\s+(?:run|start))|nunca|não|non|niet)\s+(?:run|execute|perform|carry\s+out|start|launch|exécuter|lancer|ejecutar|lanzar|iniciar|executar|eseguire|uitvoeren)\s+(?:\p{L}+\s+){1,5}$/iu;
const NO_TEST_ID_RE = /(?:^|_)X?(?:NO|NOT|OHNE|KEIN|SANS|SIN|WO)_?(?:TEST|SIMU)/i;

/**
 * What a checkbox or radio button of a selection screen switches: a run without writing, a run that writes, or neither.
 * A negated test run is an update run only where the whole label says so. "unclear": a negation stands at the test words
 * but the label says more ("No simulation log"), or an update run is negated ("No update run"), so neither its tick nor
 * its absence shows a run that writes nothing.
 */
export function runSwitch(name: string, label: string): "test" | "update" | "unclear" | undefined {
  const update = UPDATE_RUN_RE.exec(label);
  if (update) return NO_TEST_NEAR_RE.test(label.slice(0, update.index)) ? "unclear" : "update";
  const test = TEST_RUN_RE.exec(label);
  if (test) {
    const before = label.slice(0, test.index);
    const after = label.slice(test.index + test[0].length);
    if (NO_TEST_BEFORE_RE.test(before) && TEST_END_RE.test(after)) return "update";
    if (TEST_START_RE.test(before) && TEST_OFF_AFTER_RE.test(after)) return "update";
    return [NO_TEST_NEAR_RE, LEAVES_TEST_RE, NOT_RUN_RE].some((r) => r.test(before)) || TEST_OFF_NEAR_RE.test(after) ? "unclear" : "test";
  }
  if (NO_TEST_ID_RE.test(name)) return "update";
  if (TEST_RUN_ID_RE.test(name)) return "test";
  if (UPDATE_RUN_ID_RE.test(name)) return "update";
  return undefined;
}

/**
 * A report that shows a list often asks on its selection screen how the list
 * is to look: "Scope of List", "List with Items", "Layout", "Display
 * Variant". A report that asks this ends in a list (from which the user may
 * act, on a screen the guard judges again), whatever verb its title holds.
 * Known by the label, and by the parameter names SAP uses for it (LISTU,
 * P_VARI, P_LAYOUT), the same in every logon language.
 */
const LIST_CHOICE_RE = /(?<![\p{L}\p{N}])(lists?|layout|display variant|liste|listumfang|listvariante|anzeigevariante|variante d'affichage|mise en forme|lista|variante de visualización|disposición)(?![\p{L}\p{N}])/iu;
const LIST_CHOICE_ID_RE = /^(LISTU|(P|PA|SO?)?_?(VARI|VARIANT|VARIA|LAYOUT|LAYO|LVAR|ALV_?VAR\w*))$/i;

/** Does a field, checkbox or radio button of a selection screen choose how the report's list looks? */
export function listChoice(name: string, label: string): boolean {
  return LIST_CHOICE_ID_RE.test(name) || LIST_CHOICE_RE.test(label);
}

/** Names of SAP's monitors that hold a word that acts as a noun: SP01's "Output controller" lists spool requests. */
const MONITOR_NAMES = /(?<!\p{L})(output controller|ausgabesteuerung)(?!\p{L})/giu;

/** A selection screen as both GUIs read it for updateRun: its switches (checkbox or radio: SAP name, label, on), the names and labels of its inputs, its title. */
export interface RunScreen {
  switches: { name: string; label: string; on: boolean }[];
  inputs: { name: string; label: string }[];
  title: string;
  /** The title names the report: not a dialog program's screen (SAPM..., SAPL...) titled after its object, unless a popup titled for its own report. */
  titleNamesReport: boolean;
  language: string | undefined | null;
}

/**
 * Why Execute (F8, or Enter on a popup's selection screen) may write, or undefined when the selection screen is
 * like any list's. Execute is counted safe because reports read; a report that updates the database shows it in
 * one of two ways, and then Execute is a write:
 * - a switch on the screen (runSwitch): "Test Run" not ticked, "Update Run" chosen, or only one that is unclear;
 * - its title names what it does ("Deletion of Jobs") and not that it lists something, read in a covered language,
 *   where the title names the report and the screen does not ask how the list is to look (listChoice).
 * A report that updates without either sign is not caught: SAP_BLOCK_TCODES is the tool for known update programs.
 * Both GUIs (surfaces/webgui/assess.ts, surfaces/sapgui/assess.ts updateRun).
 */
export function updateRunReason(s: RunScreen): string | undefined {
  const quote = (t: string) => `"${t.replace(/\s+/g, " ").slice(0, 80)}"`;
  // A switch with no label of its own (SAP GUI gives it beside, as a label) is named by its parameter.
  const switches = s.switches.map((x) => ({ ...x, label: x.label || x.name, is: runSwitch(x.name, x.label) }));
  const update = switches.find((x) => x.is === "update" && x.on);
  if (update) return `${quote(update.label)} is chosen on this selection screen, so the report updates SAP when it runs`;
  const tests = switches.filter((x) => x.is === "test");
  if (tests.length && !tests.some((x) => x.on)) return `this report can update SAP and ${quote(tests[0]?.label ?? "")} is not chosen: choose it to run the report without writing`;
  const unclear = tests.length ? undefined : switches.find((x) => x.is === "unclear");
  if (unclear) return `this report can update SAP, and ${quote(unclear.label)} does not say clearly which choice runs it without writing`;
  if (tests.some((x) => x.on) || !s.titleNamesReport) return undefined;
  if (s.inputs.some((x) => listChoice(x.name, x.label))) return undefined;
  if (languageCovered(s.language) && !listTitle(s.title)) {
    const title = s.title.replace(MONITOR_NAMES, " ");
    const does = commitWord(title) ?? actWord(title);
    if (does) return `the title of this selection screen, ${quote(s.title)}, names something the report does (${does}), not a list it shows`;
  }
  return undefined;
}

// ---- what a popup or a menu is about ----------------------------------------------------

/**
 * "Data will be lost": the text of SAP's question before input is thrown away
 * (POPUP_TO_CONFIRM_LOSS_OF_DATA and the like). There "cancel" means "stop
 * editing", and Yes discards unsaved input: nothing is written.
 */
const LOSS_WORDS = [
  ..."will be lost|are lost|is lost|be discarded".split("|"),
  ..."geht verloren|gehen verloren|verloren gehen".split("|"),
  ..."sera perdu|sera perdue|seront perdus|seront perdues".split("|"),
  ..."se perderá|se perderán".split("|"),
  ..."será perdido|serão perdidos|serão perdidas".split("|"),
  ..."andrà perso|andranno persi|verranno persi".split("|"),
  ..."gaat verloren|gaan verloren".split("|"),
];

const LOSS_RE = wholeWords(LOSS_WORDS);

/** Does a popup's text say that unsaved input will be thrown away? */
export function discardsInput(...texts: (string | undefined)[]): boolean {
  return texts.some((t) => LOSS_RE.test(clean(t)));
}

/**
 * "Exit editing?", "Cancel editing?": the question SAP's view maintenance asks before it leaves an entry it has not
 * saved (SM30's "Cancel Entry" popup over the work area; field test 2026-12-16, OVA2). Yes leaves without saving;
 * nothing is written. Editing only: "stop/exit processing" may end a reversal as well as an entry.
 */
const QUITS_EDITING_RE = /(?<![\p{L}\p{N}])(?:(?:exit|cancel|stop|quit|leave)\s+editing|bearbeitung\s+(?:abbrechen|beenden|verlassen))(?![\p{L}\p{N}])/giu;
/** The entry such a popup is titled for: "Cancel Entry" (SM30), "Erfassung abbrechen". */
const CANCEL_ENTRY_RE = /(?<![\p{L}\p{N}])(?:cancel\s+entry|erfassung\s+abbrechen|eintrag\s+abbrechen)(?![\p{L}\p{N}])/giu;

/** Is a popup titled "Cancel Entry" (SM30's view maintenance), and nothing else? */
export const cancelEntryTitle = (title: string | undefined): boolean => /^(?:cancel\s+entry|erfassung\s+abbrechen|eintrag\s+abbrechen)$/iu.test(clean(title));

/**
 * "Continue/Confirm": the name SAP gives the Enter button (the green tick) of some popups, FB03's "Document Header"
 * among them (field test 2026-12-16). Bare words (lower case, no key), both of them, nothing else. "Confirm" alone is
 * a commit word (a confirmation is posted); only with "Continue" is it Enter's name, and the surfaces take it so only
 * for a popup's Enter over a screen that only displays.
 */
export const continuesOrConfirms = (words: string): boolean => /^(?:continue\s*\/\s*confirm|weiter\s*\/\s*bestätigen)$/iu.test(words.trim());

/**
 * Does a popup's text ask whether to leave editing without saving ("Exit editing?"), and nothing else? Once the
 * question and "Cancel Entry" are taken out, the rest names no document (a number of 3 digits or more) and no word that
 * writes or acts: "Cancel document 4711? Exit editing?", "Save the changes and exit editing?" ask more than that.
 */
export function quitsEditing(...texts: (string | undefined)[]): boolean {
  const t = texts.map((x) => clean(x)).join(" ");
  if (!QUITS_EDITING_RE.test(t)) return false;
  QUITS_EDITING_RE.lastIndex = 0;
  const rest = t.replace(QUITS_EDITING_RE, " ").replace(CANCEL_ENTRY_RE, " ");
  return !/\p{N}{3,}/u.test(rest) && !commitWord(rest) && !actWord(rest);
}

const LOG_OFF_RE = wholeWords(Object.values(COMMIT_WORDS.find((r) => r.means === "log off")?.words ?? {}).flat(), "giu", COMMIT_SEP);

/**
 * The commit a text means besides the meanings in `skip` ("log off", "confirm"): their words are taken out of
 * every reading of the text (plainText, an "&" read as a space) and the rest is read with commitWord. "Save
 * and Log Off" saves; "Log-Off", "Log &Off & Exit" mean nothing besides.
 */
export function commitBesides(skip: readonly string[], ...texts: (string | undefined)[]): string | undefined {
  const res = COMMIT_RE.filter((r) => skip.includes(r.means)).map((r) => r.re);
  for (const text of texts)
    for (const t of readings(text)) {
      const means = commitWord(res.reduce((rest, re) => rest.replace(re, " "), t));
      if (means) return means;
    }
  return undefined;
}

/**
 * Does a text mean logging off (Log Off, Abmelden...)? That ends the user's
 * SAP sessions: the guard treats it on its own (guard/guard.ts, SAP_ALLOW_LOGOFF),
 * whatever SAP_WRITE says.
 */
export function endsLogon(...texts: (string | undefined)[]): boolean {
  return texts.flatMap((t) => readings(t)).some((c) => {
    LOG_OFF_RE.lastIndex = 0;
    for (let m = LOG_OFF_RE.exec(c); m; m = LOG_OFF_RE.exec(c)) if (!negated(c.slice(0, m.index), "log off")) return true;
    return false;
  });
}

/** Questions that end the logon which LOG_OFF may not name ("Voulez-vous vous déconnecter ?", "exit the system"). */
const LOGOFF_QUESTION_RE = /(?<![\p{L}\p{N}])(?:déconnecter|déconnexion|fin de session|exit the system|leave the system|end the session|end your session|system verlassen|sitzung beenden|salir del sistema|finalizar (?:la )?sesión)(?![\p{L}\p{N}])/iu;

/**
 * Does a popup's question (its title or its text) ask whether to log off? endsLogon's words, and the questions SAP
 * asks in words of its own ("Voulez-vous vous déconnecter ?", "Do you want to exit the system?"). One rule for every
 * surface: an answer that agrees ends the logon, and the guard refuses it on its own rule (SAP_ALLOW_LOGOFF).
 */
export function asksLogoff(...texts: (string | undefined)[]): boolean {
  return endsLogon(...texts) || texts.some((t) => LOGOFF_QUESTION_RE.test(clean(t)));
}

const DROPS_SAVE_RE = /(?<![\p{L}\p{N}])(?:don'?t save|do not save|without saving|discard|nicht sichern|ohne sichern|verwerfen|ne pas (?:enregistrer|sauvegarder)|sans (?:enregistrer|sauvegarder)|no guardar|sin guardar|descartar)(?![\p{L}\p{N}])/iu;

/**
 * An answer that drops what "Save the changes before you log off?" would save ("Don't Save", "Discard", "Ohne
 * Sichern"): on a log-off question it logs off without saving, as No does.
 */
export function dropsSave(text: string | undefined): boolean {
  return DROPS_SAVE_RE.test(clean(text));
}

/** Words of a message that says SAP saved: posted, saved, created, changed, deleted... (en, de, fr, es). */
const SAVED_RE =
  /(?<![\p{L}\p{N}])(?:posted|saved|created|changed|deleted|booked|parked|released|reversed|stored|changes\s+(?:have\s+been\s+|were\s+)?made|gebucht|gesichert|gespeichert|angelegt|geändert|gelöscht|vorerfasst|freigegeben|storniert|comptabilisée?s?|sauvegardée?s?|enregistrée?s?|créée?s?|modifiée?s?|supprimée?s?|contabilizad[oa]s?|grabad[oa]s?|guardad[oa]s?|cread[oa]s?|modificad[oa]s?|borrad[oa]s?|eliminad[oa]s?|registrad[oa]s?)(?![\p{L}\p{N}])/iu;
/** ...and of one that says nothing was saved, or not yet ("No changes were made", "is being created", "can be posted"), or asks. */
const NOT_SAVED_RE =
  /(?<![\p{L}\p{N}])(?:not|no(?![.:]|\s*\d)|nothing|none|never|cannot|can't|unable|being|will|would|could|can|may|must|should|to\s+be|nicht|nichts|kein(?:e|en|er|es)?|wird|werden|würde|kann|können|soll|muss|pas|rien|aucun(?:e)?|jamais|sera|seront|serait|peut|doit|en\s+cours|ningún|ninguna|ninguno|nada|nunca|será|serán|sería|puede|debe)(?![\p{L}\p{N}])|\?/iu;

/**
 * Does SAP's message say it saved: a document posted, an order saved, a material created ("Document 100000105 was
 * posted in company code 1000", "Beleg … wurde gebucht", "Pièce … comptabilisée")? A success, an information or a
 * Fiori toast (no type), never an error or a warning; not when it says nothing was saved or not yet. SAP-256: an Enter
 * that acknowledged a Save's warning posted, and the guard rates such an Enter no write.
 */
export function saysSaved(status: { type?: string | undefined; text: string } | undefined): boolean {
  if (!status || (status.type && !/^[SI]$/i.test(status.type))) return false;
  const t = clean(status.text);
  return SAVED_RE.test(t) && !NOT_SAVED_RE.test(t);
}

/**
 * What an answer to a log-off question writes besides logging off: what its own words write ("Save", "Save and Log
 * Off"), else, for an answer that agrees, what the question asks to write ("Save the changes before you log off?").
 * `confirm` there only asks. Undefined when it only logs off.
 */
export function logoffAnswerWrites(answer: string | undefined, question: string | undefined): string | undefined {
  return commitBesides(["log off", "confirm"], answer) ?? commitBesides(["log off", "confirm"], question);
}

/**
 * The name of SAP's "Goto" menu. By SAP's menu standard it holds the
 * functions that move to other screens of the same object (Organizational
 * Levels, Company Code Data, Next Tab Page, Back): a function found there
 * navigates. Trusted only in the languages SAFE_WORDS covers.
 */
const GOTO_MENUS: Record<SafeLanguage, string[]> = { en: ["goto", "go to"], de: ["springen"], fr: ["saut", "atteindre", "aller à"], es: ["pasar a", "ir a"] };

export function isGotoMenu(language: string | undefined | null, text: string | undefined): boolean {
  if (!languageCovered(language)) return false;
  const t = clean(text).toLowerCase().replace(/&/g, "");
  return Object.values(GOTO_MENUS).some((names) => names.includes(t));
}

/**
 * Is a menu one of the list's layout menus ("Settings > Layout", "Einstellungen > Layout")? Its entries
 * ("Change...", "Choose...", "Manage...") change how the list looks; "Save..." and "Delete..." hold commit
 * words, which the surfaces check first. Trusted only in a covered language.
 */
export function layoutMenu(language: string | undefined | null, ...parents: (string | undefined)[]): boolean {
  if (!languageCovered(language)) return false;
  return parents.some((p) => !commitWord(p) && safeWord(language, clean(p).replace(/&/g, "")) === "list layout");
}

/**
 * SD's "Extras > Output > Header > Edit" and "... > Item > Edit" ("Zusätze > Nachrichten > Kopf/Position > Bearbeiten",
 * VA01, VA21, VA22...: SAP-210, #236): they open the output list (SAPDV70A), which writes nothing. A change there is saved
 * only with the document's own Save, which stays a write, as do the list's Repeat Output and every send. Only Edit right
 * below Header or Item right below Output, by whole texts in the session's language. `parents`: nearest first.
 */
const OUTPUT_EDIT: Partial<Record<string, readonly [RegExp, RegExp, RegExp]>> = {
  en: [/^edit$/i, /^(?:header|item)$/i, /^output$/i],
  de: [/^bearbeiten$/i, /^(?:kopf|position)$/i, /^nachrichten$/i],
};
export function outputListEdit(language: string | undefined | null, entry: string | undefined, ...parents: (string | undefined)[]): boolean {
  const res = OUTPUT_EDIT[languageCode(language) ?? ""];
  if (!res) return false;
  const bare = (t: string | undefined) => clean(t).replace(/\.\.\.|…/g, "").trim();
  return [entry, parents[0], parents[1]].every((t, i) => res[i]?.test(bare(t)));
}

/**
 * A button of a screen's body named, in its SAP field name, as the start of a search: BP's locator
 * "Start" (btnBUS_LOCA_SRCH01-GO), "...-SEARCH", "..._FIND". The name is the same in every logon language.
 * The surfaces still check the text first: a commit word or a word that acts (run, execute...) wins.
 */
const SEARCH_BUTTON_RE = /^wnd\[\d+\]\/usr\/(?:.*\/)?btn[^/]*(?:[-_](?:GO|SEARCH|SRCH|FIND|START_SEARCH))$/i;
export function searchButton(id: string): boolean {
  return SEARCH_BUTTON_RE.test(id);
}

// ---- function keys ------------------------------------------------------------------

/** SAP virtual keys that save on every screen: 11 is Ctrl+S. */
export const SAVE_VKEYS: ReadonlySet<number> = new Set([11]);

/**
 * SAP virtual keys that never write, whatever the screen: 0 Enter, 1 F1 help,
 * 2 F2 choose, 3 F3 back, 4 F4 value help, 12 F12 cancel, 15 Shift+F3 exit,
 * 71 Ctrl+F find, 84 Ctrl+G find next, 80 to 83 paging. A toolbar button
 * `btn[N]` is bound to virtual key N, so these are also the safe button ids.
 *
 * 8 (F8, Execute) is counted safe on purpose: it runs reports and lists
 * (VA05, ME2N, FBL1N...), which read. A report that updates the database
 * usually has a test-run flag and asks before posting, but not always:
 * the README says so, and SAP_BLOCK_TCODES is the tool for known update
 * programs. F8 and F2 are the program's own keys, though: they decide only
 * where the words of their button say no more than their own names, and F8
 * with no words only on a selection screen (guard/safe-text.ts ownKeyDecides).
 */
export const SAFE_VKEYS: ReadonlySet<number> = new Set([0, 1, 2, 3, 4, 8, 12, 15, 71, 80, 81, 82, 83, 84]);

// ---- function codes -----------------------------------------------------------------

/** Function codes that save, post or delete. Compared with each part of a code ("&DATA_SAVE" -> DATA, SAVE). */
export const COMMIT_CODES: ReadonlySet<string> = new Set([
  ..."SAVE SICH SICHERN BU BUCH BUCHEN POST BOOK UPD UPDA UPDATE DEL DELE DELETE DLT LOE LOES LOESCHEN".split(" "),
  ..."FREI FREIGABE REL RELE RELEASE APPR APPROVE STOR STORNO ACT ACTI ACTIVATE PARK HOLD SEND".split(" "),
]);

/**
 * Function codes that only move or show, compared with the whole code:
 * the standard codes of the system toolbar, and the standard functions of ALV
 * lists and grids (details, sort, filter, find, totals, print preview, views,
 * choosing or changing a layout, not saving one).
 */
export const SAFE_CODES: ReadonlySet<string> = new Set([
  ..."BACK EXIT CANC RW ABBR ENTR ENTE ENTER E ECAN P+ P++ P- P-- PICK".split(" "),
  ..."&F03 &F12 &F15 &IC1 &ETA &OUP &ODN &ILT &ILD &UMC &SUM &RNT_PREV &ALL &SAL &REFRESH %SC %SC+".split(" "),
  ..."&DETAIL &SORT_ASC &SORT_DSC &FIND &FIND_MORE &MB_FILTER &FILTER &DELETE_FILTER &MB_SUM &SUMC &MB_SUBTOT &SUBTOT".split(" "),
  ..."&PRINT_BACK_PREVIEW &MB_VIEW &VIEW_GRID &MB_VARIANT &COL0 &LOAD &INFO &MB_EXPORT".split(" "),
  // Classic ALV lists: &OL0 Change Layout, &OAD Select Layout (the dialogs only change the view; Save Layout is &AVE).
  ..."&OL0 &OAD".split(" "),
]);

const bare = (code: string | undefined) => visible(code).trim().toUpperCase().replace(/^=/, "");

/** Does a function code save, post or delete? */
export function commitCode(code: string | undefined): boolean {
  if (safeCode(code)) return false;
  return bare(code)
    .replace(/^[&%/]+/, "")
    .split(/[_\-.\s&]+/)
    .some((part) => COMMIT_CODES.has(part));
}

/** Is a function code known to only move or show? */
export function safeCode(code: string | undefined): boolean {
  return SAFE_CODES.has(bare(code));
}

/** Screens where a plain word in the command field is a transaction code, not a function code: SAP Easy Access and the older start menus. */
export const MENU_PROGRAMS: ReadonlySet<string> = new Set(["SAPLSMTR_NAVIGATION", "MENUSYST", "SAPMSYST"]);

/**
 * A code alone in the command field ("UER1") on a screen of `program`: SAP runs it as a function code of the screen,
 * not as a transaction, unless the screen is SAP Easy Access or an older start menu (MENU_PROGRAMS). False when the
 * program is not known: the transaction lists then judge it as a transaction (SAP-211).
 */
export function screenFunctionCode(code: string, program: string | undefined): boolean {
  const p = (program ?? "").trim().toUpperCase();
  return !!p && !MENU_PROGRAMS.has(p) && bareTcode(code);
}

/** The program of SAP's logon screen. This server never acts there. */
export const LOGON_PROGRAM = "SAPMSYST";

/**
 * Is this screen SAP's logon (user and password, new password, the notice of
 * a second logon)? Screen 40 of the same program is the old start menu, shown
 * after logon, and is not.
 */
export function isLogonScreen(program: string | undefined, screen: string | number | undefined): boolean {
  return (program ?? "").trim().toUpperCase() === LOGON_PROGRAM && Number(screen) !== 40;
}

/**
 * Is this SAP's start screen ("SAP", the old start menu: screen 40 of the logon program)? /n leads there from SAP Easy
 * Access, and on S/4 from a transaction too; ECC reports it as transaction S000, S/4 as none (lab 2026-12-22).
 */
export function isStartScreen(program: string | undefined, screen: string | number | undefined): boolean {
  return (program ?? "").trim().toUpperCase() === LOGON_PROGRAM && Number(screen) === 40;
}

export const LOGON_REFUSAL = "This server never logs on; log on yourself, then ask again";

/**
 * Why a command that starts the ABAP Debugger ("/h", "/hs" for system programs too) is judged as a write: in
 * the debugger a person may change values, jump over code and end the program, so it is never a plain read.
 */
export function debuggerCommand(code: string): string | undefined {
  return /^\/hs?$/i.test(code.trim()) ? "starts the ABAP Debugger, where values can be changed and code skipped" : undefined;
}

/**
 * What the agent is told when writes are off and it sent /h or /hs: not the hand-off of a write for the user to
 * save (there is none: nothing was typed), but what the command does and who may do it.
 */
export function debuggerCommandRefusal(code: string): string {
  const c = code.trim().toLowerCase();
  return `${c} was not sent: it switches on the ABAP Debugger for this session, where values can be changed and code skipped, and writes are off. If debugging is needed, ask the user to switch it on (${c}) and run the step; you may then read the debugger (sap_look).`;
}

/** The program the ABAP Debugger's own session runs (the new debugger, of SAP NetWeaver 7.0 and later). */
export const DEBUGGER_PROGRAM = "RSTPDAMAIN";

/** The classic ABAP Debugger's program: it takes over the debugged session's own window (or Web GUI tab). */
export const CLASSIC_DEBUGGER_PROGRAM = "SAPMSSY3";

/**
 * Is this screen the ABAP Debugger's, new or classic? By its program, which does not depend on the logon language;
 * a window title "ABAP Debugger(1) (Exclusive)" counts only where the program is not said.
 */
export function isDebuggerScreen(program: string | undefined, title?: string): boolean {
  const p = (program ?? "").trim().toUpperCase();
  if (p) return p === DEBUGGER_PROGRAM || p === CLASSIC_DEBUGGER_PROGRAM;
  return /^\s*ABAP Debugger\b/i.test(title ?? "");
}

export const CLOSES_SESSIONS = "closes SAP sessions; unsaved data is lost";

/** What starts a transaction in the command field: "/n", "/o", "/*", or "*" with parameters ("*SE38 RS38M-PROGRAMM=Z"), and the spaces after it. */
const START = /^(?:\/[NO*]|\*)\s*/;
/**
 * A namespaced transaction ("/SAPAPO/SDP94", "/OPT/VIM_WP"): one name, not "/o" and "PT/VIM_WP". Before any
 * start only with a namespace of 3 characters or more, as SAP's are: "/n/h" is "/n" and "/h".
 */
const NAMESPACED = /^\/([A-Z0-9_]+)\/[A-Z0-9_.]+(?![A-Z0-9_./])/;
const namespaced = (s: string, afterStart: boolean) => {
  const m = NAMESPACED.exec(s);
  return m && (afterStart || (m[1] ?? "").length >= 3) ? m : null;
};
/** A launchpad app ("SalesOrder-manage", "#Shell-startGUI~1?..."): its semantic object and action. */
const INTENT = /^#?([A-Z0-9_]+-[A-Z0-9_]+)/;
/**
 * A transaction code, up to the first character no code has. A slash inside one is part of it, as SAP reads it
 * ("V/08", "V/LD": pricing customizing; field test 2026-12-15): one slash between two parts, never at its start,
 * which is a namespace ("/SAPAPO/SDP94") or a command ("/h"). A part after it that reads as a command ("VA02/h",
 * "VA02/i") is not taken: what SAP runs then is not known.
 */
const TCODE = /^[A-Z0-9_.]+(?:\/(?!(?:HS?|I\d*)(?![A-Z0-9_.]))[A-Z0-9_.]+)?(?![A-Z0-9_./])|^[A-Z0-9_.]+/;

/**
 * An entry of the command field as SAP reads its start (in capitals): the commands that start a transaction,
 * stacked as SAP takes them ("/n*SE38": "/N", "*"); then the transaction or launchpad app they name, up to
 * the first character no name has ("/nSE38;x", "*SE38 X=1", "/nShell-startGUI~1?...": "SE38", "SE38",
 * "SHELL-STARTGUI"); then the rest. No name for a command ("/h", "/11", "/i") or a function code ("=SAVE").
 */
export function okcodeStart(value: string): { starts: string[]; name: string; rest: string } {
  let s = visible(value).trim().toUpperCase();
  const starts: string[] = [];
  for (let m = START.exec(s); m && !namespaced(s, starts.length > 0); m = START.exec(s)) {
    starts.push(m[0].trim());
    s = s.slice(m[0].length);
  }
  const ns = namespaced(s, starts.length > 0)?.[0];
  if (ns) return { starts, name: ns, rest: s.slice(ns.length) };
  const m = INTENT.exec(s) ?? (starts.length || !s.startsWith("/") ? TCODE.exec(s) : null);
  return { starts, name: m ? (m[1] ?? m[0]) : "", rest: m ? s.slice(m[0].length) : s };
}

/** Is the whole text one transaction code, as SAP Easy Access takes a word typed alone ("VA03", "V/08")? */
export function bareTcode(code: string): boolean {
  const u = visible(code).trim().toUpperCase();
  return !!u && !u.startsWith("/") && TCODE.exec(u)?.[0] === u;
}

/**
 * Entries that close sessions, read by their first word as SAP reads it: "/nex", "/nend", "/nende" (also
 * "/n ex x", "/nend;x", "/oex", "*ex", "/n/nex") end the logon; "%ex" (the log-off function code, also
 * after a start) asks to; "/i" closes a session, whatever follows it ("/i3", "/i 1", "/IWFND/..." written
 * without "/n"), and after a start too ("/n/i"), unless a namespace follows.
 */
const CLOSES = /^\/I|^(?:(?:\/[NO*]|\*)\s*)*%EX(?![A-Z0-9_])|^(?:(?:\/[NO*]|\*)\s*)+(?:(?:EX|ENDE?)(?![A-Z0-9_])|\/I(?![A-Z0-9_]+\/[A-Z0-9_.]))/;

/**
 * What an entry in the command field is:
 * - empty: nothing typed, the same as Enter;
 * - key: "/8", the function key with that virtual key number;
 * - transaction: "/nVA03", "/oVA03", "/*VA03", "/n" (back to the menu), "/o" (session list);
 * - closes: "/nex", "/nend", "/i" (CLOSES): they close sessions and drop unsaved work;
 * - commit: a function code that saves, posts or deletes;
 * - safe: a function code that only moves;
 * - unknown: anything else ("/h", "/$sync", "/nVA03 X=1", "*VA03", a function code of the screen, a bare word).
 */
export type Okcode =
  | { kind: "empty" }
  | { kind: "key"; key: number }
  | { kind: "transaction"; tcode: string }
  | { kind: "closes" }
  | { kind: "commit" }
  | { kind: "safe" }
  | { kind: "unknown"; code: string };

export function okcodeKind(value: string | undefined): Okcode {
  const u = visible(value).trim().toUpperCase();
  if (!u) return { kind: "empty" };
  const key = /^\/(\d+)$/.exec(u);
  if (key) return { kind: "key", key: Number(key[1]) };
  if (CLOSES.test(u)) return { kind: "closes" };
  const { starts, name, rest } = okcodeStart(u);
  // A transaction alone; with parameters, a "*" or a command after the start, what it runs is unknown ("/nVA03 X=1", "/n*VA03", "/n/h").
  // A slash inside only after one or two characters ("V/08"), as the lists take it: "/nSAPAPO/SDP94" is no transaction.
  if (starts.length && !rest && !starts.includes("*") && /^(\/[A-Z0-9_]+\/)?[A-Z0-9_.]*$|^[A-Z0-9]{1,2}\/[A-Z0-9_.]+$/.test(name)) return { kind: "transaction", tcode: name };
  if (starts.length || u.startsWith("/")) return { kind: "unknown", code: u };
  if (safeCode(u)) return { kind: "safe" };
  if (commitCode(u)) return { kind: "commit" };
  return { kind: "unknown", code: bare(u) };
}

/**
 * An ISO date ("2026-11-20") in the user's date format ("DD.MM.YYYY",
 * "MM/DD/YYYY", "YYYY.MM.DD" ...): SAP takes a date only as the user's
 * settings write it (ECC ME21N refused "2026-11-20", live 2026-11-23).
 * Undefined when the value is no ISO date or the format is not one of SAP's.
 */
export function isoDateAs(value: string, format: string | undefined): string | undefined {
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(value);
  if (!m || !format || format === "YYYY-MM-DD") return undefined;
  const [, y = "", mo = "", d = ""] = m;
  const f = /^(DD|MM|YYYY)([./-])(DD|MM|YYYY)\2(DD|MM|YYYY)$/.exec(format);
  if (!f || new Set([f[1], f[3], f[4]]).size !== 3) return undefined;
  const part = (p: string | undefined) => (p === "YYYY" ? y : p === "MM" ? mo : d);
  return [part(f[1]), part(f[3]), part(f[4])].join(f[2] ?? ".");
}

/** Words that say nothing about what a text names ("Maximum no. of hits" and "Row Index of Internal Tables" share only "of"). */
const NAME_STOP = new Set(["the", "and", "for", "with", "from", "der", "die", "das", "und", "von", "für", "mit"]);
const nameWords = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9äöüß]+/)
    .filter((w) => w.length > 2 && !NAME_STOP.has(w));
/** Do two texts say something alike: a word in common, or words that start the same (Valid / Validity)? */
export function alike(a: string, b: string): boolean {
  const x = nameWords(a);
  const y = nameWords(b);
  return x.some((p) => y.some((q) => p === q || (p.length >= 4 && q.length >= 4 && p.slice(0, 4) === q.slice(0, 4))));
}

/**
 * What a text that logs off does besides: "Save and Log Off" saves too. Its log-off words are taken out and the rest is
 * read for a commit word, in every reading of SAP's "&" mnemonic ("Log &Off", "Sign-Off" stay log-offs). In a popup's
 * question `confirm` only asks for the answer ("Confirm" / "Do you want to log off?").
 */
export function besidesLogoff(question: boolean, ...texts: (string | undefined)[]): string | undefined {
  return commitBesides(question ? ["log off", "confirm"] : ["log off"], ...texts);
}

/** The refusal for a button, a key, a tree node or a menu entry SAP shows greyed out: SAP would do nothing with it. */
export const greyedOut = (what: string): string =>
  `${what} is greyed out: SAP does not offer it on this screen now (in this mode, or for this data), so nothing was clicked. Look at the screen for the function that is offered, or for what has to be chosen first.`;
