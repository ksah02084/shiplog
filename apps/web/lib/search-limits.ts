// The command menu's input limit, alone in a module with no imports: the client component and the
// server action's schema both read it, and the browser bundle must not pull in the schema library.

/** The longest query the command menu sends; the input has the same `maxLength`. */
export const SEARCH_QUERY_MAX = 100;
