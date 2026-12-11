/** Every user-facing string of the app (French). */

const numberFormat = new Intl.NumberFormat('fr-FR');

export const strings = {
  search: {
    kicker: 'Catalogue',
    title: 'Ex-libris',
    placeholder: 'Titre, auteur…',
    inputLabel: 'Rechercher dans le catalogue',
    invitation: 'Cherchez un livre par son titre ou son auteur.',
    loading: 'Recherche en cours…',
    noResult: (query: string) => `Aucun livre ne correspond à « ${query} ».`,
    noResultHint: 'Vérifiez l’orthographe ou essayez un autre mot.',
    retry: 'Réessayer',
  },
  errors: {
    unreachable:
      'Le catalogue est injoignable. Vérifiez votre connexion ou que le serveur est démarré.',
    unauthorized: 'Le catalogue a refusé la clé d’accès. Vérifiez la clé de recherche configurée.',
    unknown: 'Une erreur inattendue est survenue pendant la recherche.',
  },
  book: {
    unknownAuthor: 'Auteur inconnu',
    unknownYear: 'Date inconnue',
    editions: (count: number) =>
      `${numberFormat.format(count)} ${count <= 1 ? 'édition' : 'éditions'}`,
    coverLabel: (title: string) => `Couverture de ${title}`,
  },
} as const;
