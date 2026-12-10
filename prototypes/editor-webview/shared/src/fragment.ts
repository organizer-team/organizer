/**
 * Name of the Y.XmlFragment that holds the BlockNote document inside the Y.Doc.
 * The one place this name is written: the editor and the tests import it (the server stores the
 * Y.Doc as a whole; the test "server document holds the text in FRAGMENT" reads it there).
 * The library default "prosemirror" would silently give an empty document.
 */
export const FRAGMENT = "blocknote";
