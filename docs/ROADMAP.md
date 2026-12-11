# Ex-libris : feuille de route

Le cahier des charges complet est dans [BRIEF.md](BRIEF.md). Ce document suit l'avancement, les
décisions prises en route et les points à trancher.

## Phases

| Phase                      | Contenu                                                                                                                                 | Critère de sortie                                                        | État    |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------- |
| 0. Fondations              | Monorepo, app Expo, Supabase local, ingestion Open Library, index `exlibris_books`                                                      | « petit prince » dans l'app, résultats avec couvertures                  | fait    |
| 1. Ma bibliothèque         | Auth Apple, foyer, profils, schéma + RLS + tests, ajout (recherche, ISBN, manuel), index `exlibris_library`, tenant tokens, lu / pas lu | Deux profils d'un foyer voient la même bibliothèque, chacun ses statuts  | à faire |
| 2. Scan d'étagères         | Capture, extraction vision, matching, revue, non trouvés, jeu d'évaluation, recherche par photo                                         | 150 livres importés en moins de 10 min ; rappel ≥ 85 %, précision ≥ 95 % | à faire |
| 3. Prêts, dons, provenance | Invitations, deep links, prêts, dons, historique, notifications                                                                         |                                                                          | à faire |
| 4. Social                  | Amis, bibliothèques des amis, notes, commentaires, « qui a ce livre »                                                                   |                                                                          | à faire |

## Décisions prises en Phase 0

- **Monorepo pnpm**, TypeScript strict partout. `packages/shared` est consommé directement en
  TypeScript (pas d'étape de build) par Metro, tsx et, plus tard, Deno : les imports relatifs
  gardent leur extension `.ts`.
- **Index `exlibris_books` : un document par œuvre.** Les ISBN de toutes les éditions sont normalisés en
  ISBN-13 sans tirets (c'est ce que renvoie un scan EAN-13), plafonnés à 3000 par œuvre.
  `popularity` = `ln(1 + editions_count) / ln(1 + max)`.
- **Pas d'échantillon d'éditions dans le document pour l'instant.** Il ne permet pas de retrouver
  l'`ol_edition_id` d'un ISBN scanné, qui est le vrai besoin. À traiter en Phase 1 (voir questions).
- **Clé de recherche de l'app** : en Phase 0, une clé Meilisearch limitée à l'action `search` sur
  `exlibris_books` (données publiques). En Phase 1, `search-token` émettra un seul tenant token couvrant
  `exlibris_books` (sans filtre) et `exlibris_library` (filtré par foyer) : l'app ne portera plus aucune clé statique.
- **Instance Meilisearch : celle de Cinemax** (Lab, slug `test`, Francfort), partagée avec d'autres
  projets. Tous les index de l'app portent donc le préfixe `exlibris_` (`exlibris_books`, plus tard
  `exlibris_library`), et la clé de l'app ne donne accès qu'à eux. Sa capacité est à revoir avant de
  charger le catalogue complet (environ 40 millions d'œuvres).
- **Développement local** : Meilisearch en Docker (`docker-compose.yml`, port 7711) et Supabase CLI.
  Les instances distantes ne sont que des variables d'environnement.
- **Expo Go** suffit pour la Phase 0. Un development build (EAS) devient nécessaire en Phase 1 :
  Sign in with Apple ne fonctionne avec Supabase qu'avec le vrai bundle identifier.
- **Supabase n'est pas encore branché dans l'app** : le client arrive avec l'auth en Phase 1.

## Catalogue : chiffres mesurés (dumps du 2026-11-30)

- 42 129 112 œuvres indexables (177 sans titre écartées), 57 378 709 éditions dont 1 706 709 sans
  œuvre, 15 633 023 auteurs. 6 œuvres dépassent 3000 ISBN (tronquées).
- Build DuckDB complet : environ 4 minutes (lecture des dumps comprise), `books.parquet` de 1,9 Go,
  14 Go de fichiers intermédiaires. La jointure finale se fait en 8 tranches : en une seule requête
  elle épuise la mémoire.
- Chargement des 500 000 œuvres les plus éditées sur l'instance Cinemax : 12 min 49 s (environ
  650 documents par seconde, pendant qu'un autre index de l'instance s'indexait).
- « petit prince » renvoie _Le petit prince_ (700 éditions) en premier ; « les miserable hugo »
  renvoie _Les Misérables_.

## Ajustements proposés au modèle de données (à valider avant la Phase 1)

- `household_members.id` comme clé primaire : `reads` et `reviews` référencent un membre, et un
  profil géré n'a pas de `user_id`.
- Foyer actif : `profiles.active_household_id`.
- `copies` : contrainte `CHECK` « exactement un de `ol_work_id` / `custom_book_id` ».
- `reads.work_key` / `reviews.work_key` : clé texte préfixée (`ol:OL45883W`, `custom:<uuid>`) pour
  éviter une colonne ambiguë.
- `loans.to_household_id` nullable tant que l'invitation n'est pas acceptée.

## Ce que le Lab Meilisearch fournit déjà

- **Connect** (source Supabase) est actif sur le compte : la synchro Postgres → index `exlibris_library` peut
  s'appuyer dessus, sans Edge Function `sync-library`.
- **AI Gateway** (`https://ai-gateway.meilisearch.com`, compatible OpenAI) est actif : le
  `visionProvider` du scan peut passer par lui.

## Questions ouvertes

- **ISBN → édition** : à l'ajout par code-barres, résoudre l'édition via l'API Open Library
  (`/isbn/{isbn}.json`) ou via un second index `editions` ? Le fallback Open Library puis Google
  Books pour les ISBN absents demande de toute façon une Edge Function (clé d'écriture).
- **Découpage des photos d'étagères** : les Edge Functions ont peu de mémoire et de CPU. Découper et
  redimensionner sur l'iPhone (`expo-image-manipulator`), puis envoyer les tuiles, paraît plus sûr
  que de le faire dans `scan-shelf`.
- **Popularité** : enrichir avec les dumps `ratings` et `reading-log` d'Open Library ?
- Nom définitif, modèle de vision par défaut et coût par scan, Android (voir le brief).
