import { createContext } from "react";

/**
 * Puts a text an agent suggested into the message box, for the person to read, change and send.
 * Null where there is no box, or nothing can be written in it.
 */
export const ChooseContext = createContext<((text: string) => void) | null>(null);
