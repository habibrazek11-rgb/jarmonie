/** Texte de recherche : sans accents ni majuscules. */
export const normalize = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
