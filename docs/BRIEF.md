# Brief projet : Ex-libris (nom provisoire)

App iOS pour cataloguer sa bibliothèque personnelle, la rechercher, prêter ou donner des livres, et
voir les bibliothèques de ses amis. Le cœur de l'onboarding est le scan photo des étagères : on
photographie ses bibliothèques, l'app extrait tous les livres et les ajoute.

Repo : https://github.com/qdequele/ex-libris

Ce brief est le point de départ du projet. L'avancement et les décisions sont dans
[ROADMAP.md](ROADMAP.md).

## 1. Vision produit

- **Catalogue mondial** : tous les livres existants indexés dans Meilisearch (source : Open
  Library). C'est la base de recherche et une démo de Meilisearch à grande échelle.
- **Ma bibliothèque** : je retrouve mes livres, je cherche dedans, je sais immédiatement si j'ai déjà
  un livre (et s'il est chez moi ou prêté).
- **Scan d'étagères (onboarding)** : photos des bibliothèques → extraction des titres par un modèle
  de vision → matching dans le catalogue → revue → ajout. Les livres non trouvés sont signalés et
  enregistrés quand même.
- **Recherche par photo** : je photographie une couverture ou une tranche, l'app me dit si je l'ai.
- **Foyer** : plusieurs profils partagent la même bibliothèque. Lu / pas lu, notes et commentaires
  sont propres à chaque profil.
- **Prêts et dons** : je prête (avec retour attendu) ou je donne un exemplaire à quelqu'un. J'invite
  la personne dans l'app, le livre apparaît chez elle. Je vois aussi les livres qu'on m'a prêtés.
- **Provenance** : chaque exemplaire garde son historique (de qui il vient, par qui il est passé).
- **Social** : voir les bibliothèques de ses amis, noter et commenter ses livres, dire ce qu'on a lu.

## 2. Stack

- **Mobile** : Expo (SDK récent), React Native, TypeScript strict, expo-router, EAS Build. iOS
  d'abord.
  - `expo-camera` (scan code-barres ISBN EAN-13 + photos), `expo-image-picker`,
    `expo-image-manipulator` (redimensionnement / découpe), `expo-apple-authentication`.
  - State / data : TanStack Query. Client Supabase : `@supabase/supabase-js`. Client Meilisearch :
    `meilisearch` (JS).
- **Backend** : Supabase
  - Auth (Sign in with Apple + email magic link).
  - Postgres avec RLS sur toutes les tables.
  - Storage (photos d'étagères, recadrages de tranches, couvertures perso).
  - Edge Functions (Deno) : scan, tenant tokens Meilisearch, invitations, sync.
- **Recherche** : Meilisearch Labs (Meilisearch Cloud)
  - Index `books` (catalogue mondial) et index `library` (exemplaires des utilisateurs).
  - L'app interroge Meilisearch directement avec des tenant tokens générés par une Edge Function
    (filtrés par foyer et par droits d'accès). La master key et l'admin key ne sortent jamais du
    backend.
- **IA vision** : Claude (modèle vision) en principal, GPT en fallback, idéalement via l'AI Gateway
  de Meilisearch Labs (endpoint compatible OpenAI). Prévoir une abstraction `visionProvider` pour
  pouvoir changer de modèle.

## 3. Structure du repo (monorepo)

```
/apps/mobile                 App Expo
/supabase/migrations         SQL (schéma, RLS, triggers)
/supabase/functions          Edge Functions
  /scan-shelf
  /search-token
  /invite
  /sync-library              (si pas de Meilisearch Connect)
/scripts/ingest-openlibrary  Ingestion du catalogue dans Meilisearch (Node ou Python)
/packages/shared             Types TS partagés (modèle de données, schémas zod)
```

## 4. Modèle de données

Distinction fondamentale, à respecter partout :

- **Œuvre** (`work`) : le texte. Les notes, avis et le statut « lu » portent sur l'œuvre.
- **Édition** (`edition`) : une publication précise, identifiée par l'ISBN.
- **Exemplaire** (`copy`) : le livre physique sur l'étagère. Prêts, dons, provenance et emplacement
  portent sur l'exemplaire.

Le catalogue mondial vit dans Meilisearch (pas dans Postgres). Postgres ne stocke que les références
(`ol_work_id`, `ol_edition_id`, `isbn`) et un snapshot minimal (titre, auteurs, couverture) pour
l'affichage hors ligne.

### Tables (indicatives, à affiner)

- `profiles` : `id` (= auth.users.id), `display_name`, `avatar_url`, `library_visibility`
  (`private` | `friends` | `public`).
- `households` : `id`, `name`, `created_by`.
- `household_members` : `household_id`, `user_id` (nullable), `display_name`, `role`
  (`owner` | `member`), `is_managed` (profil sans compte, ex. un enfant). Un utilisateur peut avoir
  plusieurs foyers, un foyer « actif » à la fois.
- `custom_books` : livres non trouvés dans le catalogue. `id`, `household_id`, `title`, `authors[]`,
  `isbn` (nullable), `cover_path`, `spine_crop_path`, `source` (`scan` | `manual` | `photo_search`),
  `created_by`.
- `copies` : `id`, `household_id` (propriétaire actuel), `ol_work_id`, `ol_edition_id`, `isbn`,
  `custom_book_id` (l'un des deux : catalogue ou custom), `title_snapshot`, `authors_snapshot`,
  `cover_url_snapshot`, `location` (texte libre : « Salon, étagère 2 »), `status`
  (`home` | `lent_out` | `given_away`), `added_via`
  (`scan_shelf` | `isbn` | `search` | `manual` | `gift` | `loan_in`), `created_at`.
- `loans` : `id`, `copy_id`, `type` (`loan` | `gift`), `from_household_id`, `to_user_id` (nullable
  tant que l'invitation n'est pas acceptée), `to_household_id`, `invite_id`, `status`
  (`pending` | `active` | `returned` | `completed` | `cancelled`), `due_date` (nullable),
  `started_at`, `ended_at`, `note`.
  - Prêt : l'exemplaire reste à `from_household`, apparaît chez l'emprunteur dans « Prêtés par mes
    amis ».
  - Don : à l'acceptation, `copies.household_id` passe au destinataire.
- `copy_events` : historique de provenance. `copy_id`, `type`
  (`added` | `lent` | `returned` | `given` | `received`), `from_household_id`, `to_household_id`,
  `at`. Alimentée par triggers.
- `invites` : `id`, `token`, `created_by`, `loan_id` (nullable), `type`
  (`loan` | `gift` | `friend` | `household`), `expires_at`, `accepted_by`.
- `reads` : `member_id`, `work_key` (ol_work_id ou custom_book_id), `status`
  (`to_read` | `reading` | `read`), `finished_at`.
- `reviews` : `member_id`, `work_key`, `rating` (1 à 5), `comment`, `visibility`, `created_at`.
- `friendships` : `user_a`, `user_b`, `status` (`pending` | `accepted`).
- `scan_sessions` : `id`, `household_id`, `created_by`, `status`, `created_at`.
- `scan_photos` : `id`, `session_id`, `storage_path`, `status`
  (`uploaded` | `processing` | `done` | `error`).
- `scan_items` : `id`, `photo_id`, `raw_title`, `raw_author`, `confidence`, `bbox` (jsonb),
  `spine_crop_path`, `match_status` (`matched` | `ambiguous` | `not_found`), `candidates` (jsonb,
  top 3 Meilisearch), `resolution` (`accepted` | `chose_candidate` | `saved_custom` | `skipped`),
  `copy_id`.

### RLS

- Un membre d'un foyer lit et écrit les `copies`, `custom_books`, `scan_*` de son foyer.
- Les amis acceptés lisent les `copies` et `reviews` d'un foyer si `library_visibility` le permet.
- L'emprunteur lit le `copy` et le `loan` qui le concerne.
- `reads` et `reviews` : écriture par le membre lui-même uniquement.
- Écrire des tests RLS (pgTAP ou scripts SQL) dès la Phase 1.

## 5. Meilisearch

### Index `books` (catalogue mondial)

- Source : dumps Open Library (`ol_dump_works`, `ol_dump_editions`, `ol_dump_authors`, dernière
  version). Plusieurs dizaines de millions d'éditions.
- Choix de granularité : un document par œuvre, avec la liste des ISBN et un échantillon d'éditions.
  Ça évite d'avoir 15 fois le même titre dans les résultats. Garder un champ `isbns` filtrable pour
  le lookup par code-barres.
- Document type :

```json
{
  "id": "OL45883W",
  "title": "Le Petit Prince",
  "subtitle": null,
  "authors": ["Antoine de Saint-Exupéry"],
  "first_publish_year": 1943,
  "languages": ["fre", "eng"],
  "isbns": ["9782070612758", "..."],
  "editions_count": 412,
  "cover_id": 10708272,
  "subjects": ["..."],
  "popularity": 0.93
}
```

- Settings :
  - `searchableAttributes` : `title`, `subtitle`, `authors`, `isbns`
  - `filterableAttributes` : `isbns`, `languages`, `first_publish_year`
  - `sortableAttributes` : `first_publish_year`, `popularity`
  - Ranking : règles par défaut + `popularity:desc` en custom ranking rule (proxy :
    `editions_count`).
  - Garder la tolérance aux fautes active : c'est essentiel pour le matching des tranches lues par
    l'IA.
- Couvertures : `https://covers.openlibrary.org/b/id/{cover_id}-M.jpg`.
- Script d'ingestion idempotent, en streaming (les dumps sont énormes), par batchs, avec reprise.
  Commencer par un sous-ensemble (ex. 500k œuvres les plus éditées) pour itérer vite, puis tout
  charger.
- Fallback ISBN : si un ISBN scanné n'est pas dans l'index, interroger l'API Open Library puis
  Google Books, et ajouter le résultat à l'index.

### Index `library` (exemplaires)

- Un document par `copy`, dénormalisé : titre, auteurs, couverture, `household_id`, `status`,
  `location`, emprunteur courant, `read_by` (ids des membres), `rating_avg`.
- `filterableAttributes` : `household_id`, `status`, `read_by`, `location`.
- Sync Postgres → Meilisearch : utiliser Meilisearch Connect (source Supabase) si disponible sur
  Labs ; sinon trigger Postgres + Edge Function `sync-library`.
- Accès : tenant token avec filtre `household_id IN [foyers autorisés]` (le mien + amis visibles).
  Généré par `search-token`, durée courte, rafraîchi par l'app.

## 6. Scan d'étagères (fonctionnalité clé)

C'est l'enjeu principal du produit. L'utilisateur photographie chaque bibliothèque avec son iPhone ;
l'app doit extraire tous les livres visibles, y compris tranches fines, verticales, inclinées ou à
moitié cachées.

### Flux

1. **Capture** : écran caméra dédié, plusieurs photos à la suite, conseils à l'écran (« une étagère
   ou une section par photo, bien de face, bonne lumière »). Upload dans Storage
   (`scans/{household_id}/{session_id}/{photo_id}.jpg`) en résolution élevée.
2. **Extraction** (Edge Function `scan-shelf`, asynchrone) :
   - Découper l'image en tuiles qui se chevauchent quand elle est grande (les petites tranches sont
     sinon ratées). Dédoublonner les résultats entre tuiles.
   - Appel au modèle de vision avec sortie JSON stricte :

     ```json
     {
       "books": [
         {
           "title": "...",
           "author": "... ou null",
           "confidence": 0.0,
           "bbox": [x, y, w, h],
           "notes": "tranche partiellement cachée"
         }
       ]
     }
     ```

   - Prompt : lire chaque tranche ou couverture visible, gérer le texte vertical et en plusieurs
     langues, ne rien inventer, renvoyer le texte lu même partiel, signaler les tranches illisibles
     avec `title: null` pour qu'on puisse les compter.
   - Générer un recadrage de chaque tranche à partir de la `bbox` (`spine_crop_path`) pour l'écran de
     revue.
3. **Matching** : pour chaque item, recherche dans `books` (titre + auteur). Classement :
   - `matched` : score de ranking élevé et auteur cohérent.
   - `ambiguous` : plusieurs candidats proches → garder le top 3.
   - `not_found` : rien de crédible.
   - Seuils à calibrer avec un jeu de test (voir Phase 2).
4. **Dédoublonnage** entre photos d'une même session (deux photos qui se chevauchent) et avec les
   exemplaires déjà présents dans la bibliothèque (« déjà dans ta bibliothèque »).
5. **Revue** : un écran par session, en trois sections :
   - ✅ Trouvés : liste avec couverture, tout coché par défaut, validation en un tap.
   - ❓ À préciser : choisir parmi les candidats, ou corriger le texte et relancer la recherche.
   - ⚠️ Non trouvés : message explicite « Je n'ai pas trouvé : X, Y, Z ». Bouton pour les enregistrer
     quand même en `custom_books` (titre et auteur pré-remplis, recadrage de la tranche comme
     visuel), ou les corriger, ou les ignorer.
   - Afficher la photo avec les bbox surlignées pour vérifier que rien n'a été raté ; possibilité
     d'ajouter manuellement un livre oublié.
   - Champ `location` proposé pour toute la session (« Salon, grande bibliothèque »).
6. **Validation** → création des `copies` en lot, sync Meilisearch, résumé (« 143 livres ajoutés, 6
   enregistrés hors catalogue »).

### Contraintes

- Traitement asynchrone avec progression visible ; l'utilisateur peut continuer à photographier
  pendant que les premières photos sont analysées.
- Idempotent et reprenable (une photo en erreur se relance seule).
- Coût : logger tokens et latence par photo.

## 7. Recherche par photo

Même pipeline sur une seule image (couverture ou tranche), en mode interactif : résultat en quelques
secondes. Réponse orientée « Je l'ai ? » :

- « Oui, dans Salon, étagère 2 » / « Oui, prêté à Paul depuis le 3 mars » / « Non. Ajouter ? ».

Prévoir aussi le scan code-barres ISBN (lookup `isbns` dans `books`), plus rapide quand le livre est
en main.

## 8. Prêts, dons, invitations

- Depuis un exemplaire : « Prêter » ou « Donner ». Choisir un ami existant ou générer un lien
  d'invitation (universal link / deep link `exlibris://invite/{token}`), partageable par iMessage,
  WhatsApp, etc.
- Le destinataire installe l'app ou l'ouvre, se connecte, accepte : le livre apparaît chez lui
  (« Prêté par Quentin » ou dans sa bibliothèque si c'est un don). Accepter une invitation de prêt
  crée aussi l'amitié.
- Prêt : date de retour optionnelle, bouton « Marquer comme rendu » côté prêteur.
- Don : transfert de propriété de l'exemplaire, l'historique est conservé.
- Écran Provenance sur chaque exemplaire : timeline des `copy_events` (« Offert par Claire en 2026,
  prêté à Paul, rendu »).
- Vue « Mes prêts » : ce que j'ai prêté, ce qu'on m'a prêté, en retard.
- Notifications push (Expo Notifications) : invitation reçue, livre rendu, rappel de retour.
  Phase 3.

## 9. Foyer et profils

- À l'inscription, création d'un foyer par défaut.
- Inviter un membre (lien `household`) ou créer un profil géré sans compte (enfant).
- Sélecteur de profil rapide (style Netflix) pour marquer « lu » et noter au nom du bon membre.
- La bibliothèque est commune ; lu / pas lu, notes et avis sont par profil.

## 10. Social

- Amis via invitation ou recherche par nom.
- Voir la bibliothèque d'un ami (selon sa visibilité), ses lectures, ses notes.
- « Qui parmi mes amis a ce livre ? » sur la fiche d'une œuvre : utile pour emprunter au lieu
  d'acheter.
- Notes (1 à 5) et commentaires sur les œuvres.

## 11. Écrans (MVP et suivants)

1. Onboarding : connexion → création du foyer → scan des étagères (proposé immédiatement, passable)
   → revue → arrivée dans la bibliothèque.
2. Ma bibliothèque : recherche instantanée (search-as-you-type), filtres (lu / pas lu, emplacement,
   prêtés, membre), grille de couvertures ou liste.
3. Ajouter : scan d'étagère, scan ISBN, photo d'un livre, recherche catalogue, saisie manuelle.
4. Fiche exemplaire : infos, emplacement, statut de lecture par profil, note, prêter / donner,
   provenance.
5. Prêts : prêtés / empruntés / en retard.
6. Amis : liste, bibliothèque d'un ami.
7. Réglages : foyer, membres, visibilité, compte.

## 12. Phases

### Phase 0 : fondations

- Monorepo, app Expo qui tourne sur simulateur iOS, projet Supabase local (CLI) + distant, variables
  d'environnement, lint, CI basique.
- Script d'ingestion Open Library sur un sous-ensemble, index `books` configuré sur Meilisearch
  Labs.
- Critère : recherche « petit prince » dans l'app via Meilisearch, résultats avec couvertures.

### Phase 1 : ma bibliothèque

- Auth Apple, foyer, profils, schéma + RLS + tests RLS.
- Ajout par recherche catalogue et par scan ISBN, saisie manuelle (custom).
- Index `library`, sync, tenant tokens, recherche dans ma bibliothèque, lu / pas lu par profil.
- Critère : deux profils d'un foyer voient la même bibliothèque, chacun avec ses statuts de lecture.

### Phase 2 : scan d'étagères

- Pipeline complet (capture, extraction, découpage, matching, revue, non trouvés).
- Jeu d'évaluation : 10 à 20 photos réelles d'étagères annotées à la main (liste des livres
  présents). Script qui mesure rappel (livres trouvés / livres présents) et précision du matching.
  Objectif initial : rappel ≥ 85 %, précision ≥ 95 % sur les livres validés automatiquement.
- Recherche par photo.
- Critère : une bibliothèque de 150 livres scannée et importée en moins de 10 minutes, avec la liste
  des non trouvés.

### Phase 3 : prêts, dons, provenance

- Invitations, deep links, prêts, dons, historique, notifications.

### Phase 4 : social

- Amis, bibliothèques des amis, notes, commentaires, « qui a ce livre ».

## 13. Conventions

- TypeScript strict partout, schémas zod partagés entre app et Edge Functions.
- Identifiants, code et commits en anglais.
- Aucune clé secrète dans l'app (Meilisearch admin, LLM) : tout passe par les Edge Functions.
- Migrations SQL versionnées, jamais de changement de schéma manuel en prod.
- Tests : RLS, matching (jeu d'évaluation), Edge Functions.
- UI sobre et élégante, inspiration bibliothèques anciennes (typographie à empattements pour les
  titres, tons papier / bois), sans tomber dans le pastiche.

## 14. Questions ouvertes

- Nom définitif de l'app (Ex-libris, Mazarine…) : vérifier INPI et App Store.
- Granularité finale de l'index `books` (œuvre vs édition) après tests sur les vraies données.
- Modèle de vision par défaut et coût par scan.
- Android plus tard ? (Expo le permet, à ne pas bloquer dans les choix techniques.)
