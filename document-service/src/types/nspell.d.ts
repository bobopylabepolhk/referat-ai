declare module 'nspell' {
  export interface NSpellInstance {
    correct(word: string): boolean;
    suggest(word: string): string[];
    add(word: string): NSpellInstance;
    remove(word: string): NSpellInstance;
  }

  function nspell(
    aff: string | Uint8Array | { aff: string | Uint8Array; dic: string | Uint8Array },
    dic?: string | Uint8Array,
  ): NSpellInstance;

  export default nspell;
}
