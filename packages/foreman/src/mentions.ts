/**
 * The text with a zero-width space after every `@`, so GitHub notifies
 * nobody. An `@` written as an HTML entity becomes one too: GitHub reads it so.
 */
export function withoutMentions(text: string): string {
  return text.replace(/@|&#0*64;|&#x0*40;|&commat;/gi, "@​");
}
