# Ex-libris : feuille de route

Le cahier des charges complet est dans [BRIEF.md](BRIEF.md). Ce document suit l'avancement, les
décisions prises en route et les points à trancher.

## Phases

| Phase                      | Contenu                                                                                                                                 | Critère de sortie                                                        | État                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| 0. Fondations              | Monorepo, app Expo, Supabase local, ingestion Open Library, index `exlibris_books`                                                      | « petit prince » dans l'app, résultats avec couvertures                  | fait                                                               |
| 1. Ma bibliothèque         | Auth Apple, foyer, profils, schéma + RLS + tests, ajout (recherche, ISBN, manuel), index `exlibris_library`, tenant tokens, lu / pas lu | Deux profils d'un foyer voient la même bibliothèque, chacun ses statuts  | fait                                                               |
| 2. Scan d'étagères         | Capture, extraction vision, matching, revue, non trouvés, jeu d'évaluation, recherche par photo                                         | 150 livres importés en moins de 10 min ; rappel ≥ 85 %, précision ≥ 95 % | fait, vision simulée (voir plus bas)                               |
| 3. Prêts, dons, provenance | Invitations, deep links, prêts, dons, historique, notifications                                                                         |                                                                          | fait, revu, migrations sur le projet distant                       |
| 4. Social                  | Amis, bibliothèques des amis, notes, commentaires, « qui a ce livre »                                                                   |                                                                          | fait, revu, migrations sur le projet distant ; push réel non testé |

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
- Index en ligne au 2026-12-12 : les 2 381 182 œuvres les plus éditées, plus les 2 291 971 œuvres
  qui ont une édition française (`pnpm ingest push --language fre`). Avant cet ajout, seules
  111 000 œuvres françaises environ étaient en ligne, d'où beaucoup de livres français non
  reconnus au scan. Les 42 millions ne tiennent pas sur l'instance (disque de 32 Go, 20 Go occupés).
- Classement (2026-12-12) : `popularity:desc` passe juste après `typo`. En dernière position, une
  étude en une édition intitulée « 1984 de George Orwell » passait devant le roman (728 éditions)
  pour « 1984 orwell ».
- Titres des éditions (2026-12-12, à la demande de l'utilisateur) : chaque œuvre porte
  `edition_titles`, jusqu'à 20 titres distincts de ses éditions, toutes langues, cherchables après
  les auteurs et jamais affichés. Une traduction est trouvée par son titre (« harry potter à
  l'école des sorciers », « le maître et marguerite », « millénium… »). 877 000 titres pour les
  4,56 millions d'œuvres en ligne ; la base passe de 22,7 à 22,8 Go. Le titre affiché reste
  celui de l'œuvre, parfois dans la langue d'origine (« Мастер и Маргарита »).
- ISBN : l'index par œuvre en contient 9,5 millions sur 35,3 millions. Un code-barres absent
  passe par Open Library puis Google Books (`isbn-lookup`).
- **Catalogue par édition** (décidé par l'utilisateur le 2026-12-12) : un titre cherchable ne
  suffit pas, il faut afficher le titre de l'édition (en français pour un livre français). Nouvel
  index `exlibris_editions`, clé `key` : une fiche par édition avec un ISBN (35,6 M), une par
  œuvre sans ISBN (sa meilleure édition, 15,9 M), une par œuvre sans édition ; 51,6 M fiches.
  Chaque fiche porte l'œuvre (`id`), ses auteurs et sa popularité. La recherche garde une fiche
  par œuvre (`distinct: id`) ; `edition_score` (français, couverture, éditeur connu, année) vient
  juste après la popularité, sinon « 1984 orwell » montrait une auto-édition intitulée
  « 1984 - George Orwell ». L'ajout enregistre l'édition, son ISBN, son titre et sa couverture.
  Mesuré en local sur 2 M fiches : 1,4 Go utilisés et
  2,1 Go de base par million, soit environ 75 Go utilisés et 110 Go de base pour tout le
  catalogue : il faut une instance plus grosse que l'actuelle (32 Go de disque).
- Envoi en ligne (2026-12-12/13, instance agrandie par l'utilisateur) : 51 603 279 fiches,
  aucune tâche en échec. `push` garde jusqu'à `--max-pending` lots (64 par défaut) en attente
  dans la file pour que Meilisearch les fusionne en gros lots : à cette taille, le coût fixe d'un
  lot domine (un lot seul de 50 000 fiches prenait de 3 à 20 min). Les requêtes sont coupées à
  20 Mo (Meilisearch Cloud refuse parfois plus avec un 413, et un lot refusé est coupé en deux).
- Réglages allégés (2026-12-13, à la demande de l'utilisateur) : `isbns` n'est plus cherchable
  mais filtrable, l'app transforme un ISBN tapé en filtre `isbns = "…"` ; plus de tri ni de
  filtre inutiles, `facetSearch` désactivé, proximité par attribut. Puis compaction de l'index.
  En ligne : base 152,2 Go et 92,5 Go utilisés avant ; 77,1 Go utilisés après les réglages
  (1 h 42 de réindexation) ; base 86,9 Go après la compaction (43 min). Recherches vérifiées :
  « harry potter », « 1984 orwell », « le petit prince » et le filtre ISBN (5 ms). Fonctions
  search-token, isbn-lookup, scan-shelf et photo-search redéployées le 2026-12-13.
- Ancien index retiré (2026-12-13, l'utilisateur est le seul testeur) : build 6 envoyé sur
  TestFlight, le jeton ne couvre plus que `exlibris_editions` (désormais `indexes.books`) et
  `exlibris_library`, `exlibris_books` (4,56 M œuvres) est supprimé : base 75,7 Go, 69,4 Go
  utilisés. Les builds 5 et antérieurs ne cherchent plus. Build 6 essayé par l'utilisateur sur son
  téléphone le 2026-12-13 : tout fonctionne.
  Le scan n'enregistre pas encore l'édition. « dune herbert » montre d'abord un guide d'étude
  plus populaire que le roman.

## Décisions prises en Phase 1

- **Modèle de données** : `household_members.id` est la clé des profils (un profil géré n'a pas de
  `user_id`) ; foyer actif dans `profiles.active_household_id` ; `copies` porte une contrainte
  « exactement un de `ol_work_id` / `custom_book_id` » et une colonne générée `work_key`
  (`ol:OL45883W` ou `custom:<uuid>`), qui sert de clé à `reads` et `reviews`. Les tables des phases
  suivantes (`loans`, `invites`, `friendships`, `scan_*`) existent déjà, fermées par défaut.
- **Connexion** : code à 6 chiffres reçu par e-mail (fonctionne dans Expo Go) et Sign in with Apple
  (flux natif par id token, à tester sur un development build). À l'inscription, un trigger crée le
  profil, un foyer par défaut et le membre propriétaire.
- **Écriture des statuts de lecture** : pour son propre profil, ou pour un profil géré de son
  foyer. C'est ce qui permet le sélecteur « Qui lit ? ».
- **L'app ne porte plus aucune clé Meilisearch.** `search-token` émet un tenant token d'une heure :
  `exlibris_books` sans filtre, `exlibris_library` filtré sur les foyers de l'appelant. Deux clés
  côté backend, créées par `pnpm ingest setup` : une clé d'écriture limitée aux index `exlibris_*`
  et une clé parente de recherche pour signer les tokens. La master key ne sert qu'à ce script.
- **Synchro Postgres → `exlibris_library`** : table outbox alimentée par triggers, vidée par la
  fonction `sync-library` (réveillée par `pg_net`, relancée chaque minute par `pg_cron` tant qu'il
  reste des lignes). Un document invalide part en lettre morte au lieu de bloquer le lot. Ce choix
  fonctionne en local comme en distant ; Connect reste une option pour plus tard.
- **ISBN** : `isbn-lookup` cherche dans `exlibris_books`, puis Open Library, puis Google Books, et
  résout l'édition via Open Library. Depuis une source externe, seul l'ISBN demandé est ajouté au
  catalogue partagé (Open Library est modifiable par tous).
- **Durcissement après relecture** : colonnes serveur (`id`, `created_at`, `created_by`) non
  modifiables par l'app, contraintes sur les listes d'auteurs et les longueurs, suppression du foyer
  quand son dernier compte disparaît, avis privés visibles du seul profil auteur, confirmation
  d'e-mail activée et mot de passe de 12 caractères minimum.
- **Hors recherche** : si Meilisearch ou `search-token` ne répond pas, la bibliothèque est lue dans
  Postgres et l'ajout manuel reste possible.

## Décisions prises en Phase 2 (backend)

- **Découpage sur l'iPhone** : l'app envoie la photo (≤ 2400 px) et des tuiles qui se chevauchent
  de 15 % (≤ 1568 px, au plus 12), calculées par `computeTileGrid` (`packages/shared`). Les
  rectangles des tuiles sont stockés dans `scan_photos.tiles` ; aucune image n'est traitée dans les
  Edge Functions, qui ne font qu'envoyer les tuiles au modèle.
- **Vision** : une interface, deux fournisseurs. `fixture` (étagère fictive de 14 livres du
  catalogue, sans clé, par défaut en local et dans les tests) et `openai-compatible` (AI Gateway,
  `anthropic/claude-sonnet-5-5`, repli sur `openai/gpt-5.5`, une relance avant le repli). Image en
  base64 dans la requête : marche avec une stack locale et sans URL signée qui expire.
- **Traitement asynchrone** : `scan-shelf` vérifie l'accès, réclame la photo et répond 202 ; la
  suite tourne en tâche de fond (`EdgeRuntime.waitUntil`). L'app suit l'avancement par Realtime
  (ou en interrogeant `scan_photos`). Relancer une photo en erreur ou bloquée depuis plus de
  5 minutes est sûr ; chaque passage est tracé dans `scan_photo_runs` (modèle, jetons, latence).
- **Doublons et livres déjà possédés** calculés en base, sous verrou de session, à l'écriture des
  résultats d'une photo (`duplicate_of_item_id`, `existing_copy_id`).
- **Matching** pur et testé (`scan-matching.ts`) : normalisation (accents, articles, ponctuation,
  « T.1 »), titres comparés avec tolérance aux fautes de lecture, auteur cohérent, œuvres
  Open Library en double regroupées. Seuils nommés, **non calibrés** : à régler avec
  `pnpm eval:scan` sur des photos annotées (`eval/shelves/`).
- **Validation** : `commit_scan_session` crée toutes les copies dans une transaction et peut être
  rappelée sans effet. La recherche par photo (`photo-search`) est synchrone et efface l'image
  envoyée.

## État de la Phase 2

- Tout le parcours fonctionne dans le simulateur : choix des photos, découpage en tuiles sur
  l'iPhone, envoi, analyse, revue en trois sections, validation, résumé, et « Je l'ai ? » par photo.
- **La lecture des photos est simulée en local** (fournisseur `fixture` : une étagère type de 14
  livres réels). Le client du vrai modèle de vision (AI Gateway, `anthropic/claude-sonnet-5-5`,
  repli `openai/gpt-5.5`) est écrit et testé avec des réponses simulées, jamais appelé pour de vrai.
- **Reste à faire avec une clé AI Gateway et 10 à 20 photos annotées** (`eval/shelves/`) :
  mesurer rappel et précision avec `pnpm eval:scan`, calibrer les seuils du matching, choisir le
  modèle par défaut et chiffrer le coût par photo. Le critère « 150 livres en moins de 10 minutes »
  n'est donc pas encore vérifié.
- La caméra n'a pas pu être essayée (le simulateur n'en a pas) : le parcours a été validé avec la
  photothèque.

## État de la Phase 3 (2026-12-11)

- Backend et app livrés en local : bibliothèques partagées par invitation (lien ou code de
  10 caractères), plusieurs bibliothèques avec sélecteur, statistiques de lecture par personne,
  prêts (à un ami, à un nom, par lien), dons avec transfert de l'exemplaire, retour déclaré par
  l'un ou l'autre côté, provenance, onglet Prêts, notifications dans l'app.
- Parcours à deux joués pour de vrai contre le backend local (l'autre personne par script).
  Non vérifiés : notifications push sur un téléphone, liens profonds hors Expo Go, second appareil.
- Revue de sécurité indépendante du backend : 14 constats (1 élevé, 4 moyens, 9 faibles), aucun
  critique. Le plus sérieux : une course dans le transfert de propriété permettait à un simple
  membre de faire nommer un complice propriétaire. Corrections en cours ; **rien de la Phase 3
  n'est poussé sur le projet Supabase distant tant qu'elles ne sont pas faites et vérifiées.**
- Changements prévus par ces corrections : un document de recherche séparé pour l'emprunteur
  (sans l'emplacement ni les lectures du prêteur), jeton de recherche valable 10 minutes au lieu
  d'une heure, déplacement d'un exemplaire entre ses bibliothèques par une fonction dédiée.

## Corrections de sécurité de la Phase 3 et backend de la Phase 4 (2026-12-11)

- Les 14 constats de la revue sont corrigés, chacun avec un test : propriétaire unique par
  bibliothèque (index unique) et promotion du plus ancien membre si le propriétaire supprime son
  compte ; chemins de stockage vérifiés ; invitations et prêts en attente d'un membre parti annulés ;
  file des notifications bornée (10 appareils par personne, abandon après 5 essais) ; appels GET
  refusés sur les invitations ; document de recherche séparé pour l'emprunteur (`doc_kind`,
  `copy_id`, sans emplacement ni lectures du prêteur) ; déplacement d'un exemplaire par
  `move_copy` ; jeton de recherche de 10 minutes ; textes des notifications au tutoiement.
- Phase 4 (backend) : amis par recherche de nom (désactivable : `profiles.discoverable`) ou par
  lien, demandes d'ami ; visibilité d'une bibliothèque pour les amis de ses membres
  (`households.friends_visibility`, réglée par le propriétaire, `friends` par défaut, `private`
  pour les bibliothèques dont un membre avait choisi « privé ») ; partage de ses lectures et avis
  (`profiles.library_visibility`, réglage de la personne) ; bibliothèque d'un ami en lecture seule
  (titre, auteurs, couverture, disponible ou prêté ; jamais l'emplacement, la provenance ni les
  lectures des enfants) ; notes et avis par œuvre ; « qui parmi mes amis l'a » et demande
  d'emprunt (statut `requested`, acceptée ou refusée par un membre de la bibliothèque).
- La recherche dans la bibliothèque d'un ami passe par Postgres, pas par Meilisearch : suffisant
  pour des bibliothèques de quelques milliers de livres, à revoir au-delà.
- Une demande d'emprunt compte comme le prêt ouvert de l'exemplaire : le propriétaire doit la
  refuser avant de prêter ce livre à quelqu'un d'autre.

## Corrections de la revue de la Phase 4 (2026-12-11)

- Une demande d'emprunt ne bloque plus l'exemplaire : le propriétaire peut le prêter, le donner
  ou le déplacer, ce qui refuse les autres demandes (notification `loan_declined`). Plusieurs amis
  peuvent demander le même livre. Une demande sans réponse expire après 14 jours (statut
  `expired`) ; après un refus, la même personne ne peut redemander ce livre pendant 7 jours.
- Les demandes devenues sans objet sont annulées sans notification : le demandeur rejoint la
  bibliothèque, l'ami qui la rendait visible la quitte, ou le demandeur supprime son compte. Quand
  un membre supprime son compte, ses prêts et dons proposés sont annulés et ses invitations
  révoquées.
- Les titres et couvertures montrés à un non-membre ne viennent que des bibliothèques qu'il peut
  voir ; les couvertures ne sont montrées que si elles viennent d'Open Library en https.
- Recherche de personnes : 3 lettres minimum. Une demande d'ami annulée ne peut être renvoyée
  avant 24 heures ; au-delà de 3 demandes en 30 jours, plus de notification.
- Les avis ne s'écrivent que par `upsert_review` / `delete_review`.
- Accepté tel quel : un jeton de notification déjà enregistré passe au dernier compte qui
  l'enregistre (un téléphone qui change de main), limité à 10 appareils par personne.

## Seconde revue de la Phase 4 (2026-12-11)

- La revue de contrôle confirme les 9 corrections ; 5 restes mineurs corrigés : couvertures
  personnelles de retour dans la liste des prêts (prêteur et emprunteur en cours), délai de 7
  jours après un refus appliqué au livre et non à l'exemplaire, au plus 3 notifications de
  demande d'emprunt par personne et par bibliothèque en 30 jours, 24 heures avant de redemander
  un livre après avoir retiré sa demande, titre d'un avis caché aux amis qui ne voient pas la
  bibliothèque d'où il vient, et retrait de sa propre demande d'ami soumis au délai de 24 heures.
- Les 20 migrations des Phases 3 et 4 sont appliquées au projet distant `ex-libris` (26 en tout).
- Déploiement du 2026-12-11 sur le projet distant : les six fonctions, leurs secrets (Meilisearch
  Cinemax : index `exlibris_library` créé, clé backend et clé parente des jetons), les secrets du
  Vault et les quatre tâches planifiées (elles tournent sans erreur). L'ancienne clé de recherche
  de l'app sur Cinemax est supprimée. La configuration Auth y est aussi : code à 6 chiffres par
  e-mail, mot de passe de 12 caractères, Apple (l'app et Expo Go ; retirer Expo Go avant la sortie).
  Restent à faire : un serveur SMTP (l'envoi intégré de Supabase n'écrit qu'à l'équipe du projet), la clé de l'AI Gateway
  pour le scan (sans elle, `scan-shelf` et `photo-search` échouent à distance), et un essai
  complet avec un vrai compte.

## Catalogue sur Cinemax (2026-12-11)

- L'instance a 32 Go de disque et 4 Go de mémoire. Chargé : les œuvres ayant au moins 3 éditions
  (2 381 182), limite retenue pour garder de la marge sur ce disque.
- Mesuré entre 500 000 et 1,5 million : environ 1,9 ko d'index et 3,3 ko de fichier par œuvre.
  Extrapolation pour les 42 millions : environ 70 Go d'index, jusqu'à 120 Go de fichier ; il
  faudrait 150 à 200 Go de disque et plus de mémoire. Décision d'agrandir l'instance à prendre.
- Classement : avec 2,4 millions d'œuvres, « petit prince » renvoyait d'abord des doublons
  obscurs titrés exactement « Petit Prince ». Décision du 2026-12-11 : la recherche tapée dans
  l'app trie par popularité au moment de la requête (après la pertinence des mots, avant
  l'exactitude) ; l'index garde la popularité en dernier, car l'ordre inverse rendait le
  rapprochement du scan moins sûr sur les titres génériques (« Stendhal », « Mémoires » passaient
  à tort en « trouvé »). Mesuré sur 30 requêtes : le premier résultat change pour 11, en mieux pour
  les titres connus (Harry Potter, Tintin, Astérix) ; les noms d'auteur seuls restent mal servis
  dans les deux ordres (on trouve des livres sur l'auteur, pas ses œuvres).
- Le push envoie jusqu'à 16 lots d'avance (1 100 documents/s contre 650 avec 3 lots et une file
  occupée).

## Éditions : invisibles pour l'utilisateur (dit le 2026-12-11)

- L'utilisateur veut savoir quels livres il a, pas quelle édition. L'app ne montre et ne demande
  jamais d'édition ; `ol_edition_id` et `isbn` restent des champs facultatifs d'un exemplaire.
- Les éditions ne servent qu'à construire le catalogue : ISBN → œuvre (scan du code-barres),
  nombre d'éditions (classement et choix des 500 000 premières œuvres), couverture de repli.
- Conséquence visible, acceptée pour l'instant : le titre et la couverture affichés sont ceux de
  l'œuvre dans Open Library, souvent en anglais (« The Hobbit », « Swann's Way », couverture
  allemande pour Bel-Ami). Afficher l'édition française quand elle existe a été proposé et écarté
  le 2026-12-11 : on garde le plan d'origine.
- **Couverture (révisé le 2026-12-12, à la demande de l'utilisateur)** : la première couverture de
  l'œuvre est souvent la plus ancienne (la toile de 1949 pour _1984_). Le catalogue prend
  maintenant celle d'une édition récente, dans cet ordre : éditions françaises
  (`PREFERRED_COVER_LANGUAGE`), éditeur connu, année la plus récente ; à défaut, celle de l'œuvre.
  Un éditeur est connu à partir de 500 éditions dans le dump, sauf les réimpressions à la demande,
  l'autoédition et les « s.n. » (`UNKNOWN_PUBLISHER_PATTERN`) : sans ce filtre, _1984_ prenait une
  réédition « Illustré et annoté » de 2018 ; avec, le Folio de 1993. Le titre reste celui de
  l'œuvre. Les exemplaires déjà ajoutés gardent leur `cover_url_snapshot`.

## Direction artistique « Bouquin » (choisie le 2026-12-11)

- Choisie parmi cinq pistes : la direction E, « Bouquin, en plus doux ». Fond crème `#FBF6EC`,
  surfaces blanches bordées d'un filet `#EADFCB`, accent tomate. Le tomate vif `#E4572E` n'est pas
  assez contrasté pour du texte : boutons et textes d'accent utilisent `#C8441E` (4,5:1 sur la
  crème). Trois tons pastel (beurre, sauge, ciel) marquent les statuts de lecture et les avatars.
- Polices : Bricolage Grotesque pour les titres et les boutons, DM Sans pour le texte, chargées
  avec expo-font. Les jetons sont dans `apps/mobile/src/theme.ts`.
- Bouquin, la mascotte (un livre rouge avec un visage), n'apparaît qu'aux moments clés : accueil,
  bibliothèque vide, fin d'un scan, icône et écran de lancement. Les étiquettes « autocollants »
  inclinées restent rares (catalogue ou fiche perso d'un livre).
- Pas encore de thème sombre : l'app reste claire.
- Couvertures générées (demandées le 2026-12-13) : un livre sans couverture, ou dont l'image ne
  charge pas, reçoit une couverture dessinée avec son titre et son premier auteur. Motif (13),
  palette de toile (16) et mise en page (carton, bandeau, haut uni) sont tirés d'un hachage du
  titre et de l'auteur : le même livre garde la même couverture, deux voisins se ressemblent
  rarement. Le texte est toujours sur un aplat contrasté (4,5:1 vérifié par les tests). Code dans
  `apps/mobile/src/lib/cover-design.ts` et `components/generated-cover.tsx`.
- Maquettes E reprises le 2026-12-12 :
  - **Accueil de la bibliothèque** : « Salut … » et le nom de la bibliothèque (qui ouvre le
    changement de bibliothèque), « N livres à la maison », pastilles (chez des amis, qui
    t'attendent, à rendre) qui ouvrent la liste filtrée, puis « Ta pile à lire » (en cours puis à
    lire), « Rangés récemment » et toute la bibliothèque. Les compteurs et les étagères
    disparaissent pendant une recherche ou avec un filtre.
  - **Résultat du scan** (nouvel écran `scan-result`, entre la capture et la revue) : attend la fin
    de l'analyse, puis « N livres trouvés », les tranches dessinées (un « ? » sur les douteuses) et
    trois compteurs. « Ranger les N livres » valide le scan tout de suite (les livres à vérifier ne
    sont pas ajoutés) et revient à la bibliothèque ; « D'abord vérifier » ouvre la revue, qui
    garde son écran de fin.

## Navigation sans barre d'onglets (décidée le 2026-12-11)

- Plus de barre d'onglets : la bibliothèque est l'écran d'accueil, avec en haut un bouton **+**
  tomate et l'avatar.
- Plus de cloche ni de liste de notifications dans l'app : les notifications push restent, et
  l'avatar porte une pastille tomate quand un prêt ou une demande d'ami attend une réponse.
- Les filtres de la bibliothèque sont repliés derrière un bouton à côté du compteur, toujours
  par défaut (même si un filtre est actif, décidé le 2026-12-12) ; le bouton affiche le nombre de
  filtres actifs.
- L'avatar est à côté du **+** (2026-12-12) et ouvre le Profil, qui commence par « Mes
  bibliothèques » : on y change de bibliothèque sur place, on en crée une ou on en rejoint une ;
  suivent les prêts, les réglages de la bibliothèque active, les amis, la confidentialité et le
  compte. Le nom de la bibliothèque sous « Salut … » ouvre toujours le sélecteur rapide.
- **+** ouvre Ajouter dans une feuille modale (recherche, scan d'étagère, photo, code-barres, saisie
  manuelle). « Voir la fiche » ferme la feuille et ouvre le livre sur la bibliothèque.
- **Prêter et donner se font depuis la fiche d'un livre** : la section Prêt est remontée juste sous
  « Ta lecture ». L'onglet Prêts disparaît ; la liste « Mes prêts » (prêtés, empruntés, en retard,
  demandes à accepter, historique) s'ouvre depuis le Profil et depuis les notifications.
- **L'avatar ouvre le Profil**, qui remplace l'onglet Réglages : nom et e-mail, Mes prêts, la
  bibliothèque (nom, « Qui lit ? », membres, lectures, mes bibliothèques), les amis, la
  confidentialité et le compte. Les statistiques de lecture quittent l'en-tête de la bibliothèque
  pour le Profil.
- Remplace la décision de la Phase 4 « Amis s'ouvre depuis l'en-tête des Prêts » : Amis s'ouvre
  depuis le Profil (et reste dans l'en-tête de Mes prêts).

## Partage d'une bibliothèque (demandé le 2026-12-11, à livrer en Phase 3)

- Partager une bibliothèque, c'est **inviter quelqu'un à créer son compte et à la rejoindre**. La
  personne invitée a son propre compte et la bibliothèque devient aussi la sienne : mêmes droits
  sur les livres que celle qui l'a invitée.
- **Une personne peut avoir plusieurs bibliothèques** (la sienne, celle de la maison de famille…)
  et passe de l'une à l'autre dans l'app.
- **Statistiques de lecture par bibliothèque** : pour chaque personne, la part des œuvres de la
  bibliothèque qu'elle a lues (« Claire a lu 42 %, Quentin 31 % »).
- Dans l'interface on parle de « bibliothèque », pas de « foyer » (le code garde `household`).
- À confirmer : les profils sans compte (un enfant) restent possibles à côté des membres invités.

## Ce que le Lab Meilisearch fournit déjà

- **Connect** (source Supabase) est actif sur le compte : la synchro Postgres → index `exlibris_library` peut
  s'appuyer dessus, sans Edge Function `sync-library`.
- **AI Gateway** (`https://ai-gateway.meilisearch.com`, compatible OpenAI) est actif : le
  `visionProvider` du scan peut passer par lui.

## Scan : reconnaissance de texte sur l'appareil d'abord (décidé le 2026-12-11)

- Le scan d'étagère commencera par la reconnaissance de texte d'Apple (Vision), sur l'iPhone :
  gratuite, instantanée, hors ligne, et la photo ne quitte pas le téléphone. Un modèle de vision
  (AI Gateway) sert de secours pour ce qu'elle ne lit pas : numéros de tome stylisés, logos, dos
  illisibles. Essai et chiffres dans [SCAN-CALIBRATION.md](SCAN-CALIBRATION.md).
- Fait le 2026-12-12 : module natif (`apps/mobile/modules/text-recognition`, build de
  développement, plus Expo Go). Quand les titres sont assez gros, la photo part entière avec le
  texte lu, en un seul appel au modèle (Sonnet) ; sinon en tuiles comme avant. Conseil de prise de
  vue sur l'écran de capture, et après chaque photo (ou import), « rapproche-toi » si les titres
  sont trop petits ou illisibles, avant tout envoi. Colonne `scan_photos.ocr_lines`.
- Déployé le 2026-12-12 sur le projet distant : migration `ocr_lines`, fonctions, clé du Gateway.
  Projet EAS `@qdequele/ex-libris` créé. Ensuite, `deploy.yml` déploiera à chaque fusion dans
  `main` une fois les secrets GitHub en place.
- Reste : la première build TestFlight (`eas build --platform ios --profile production
--auto-submit`, avec le compte Apple), la mesure avec `pnpm eval:scan --whole-photo --apple-ocr` sur les
  photos annotées, puis se passer du modèle quand le texte d'Apple suffit (regroupement des lignes
  par dos).

## Vérification régulière du catalogue (décidée le 2026-12-13)

- Un job quotidien (pg_cron `exlibris_catalogue_refresh`, 3 h 17) appelle la fonction
  `refresh-catalogue` (`x-sync-secret`, comme `notify`). Chaque exemplaire concerné est revu au plus
  une fois par semaine (`private.catalogue_checks`, hors de `copies` pour ne pas réindexer la
  bibliothèque) ; 200 exemplaires par passage.
- Un livre du catalogue sans couverture reçoit celle de son édition (son ISBN), sinon de la
  meilleure édition de l'œuvre qui en a une. Une couverture existante n'est jamais remplacée.
- Un livre personnel dont l'ISBN est maintenant dans le catalogue y est relié **sans demander**
  (choix de l'utilisateur). Trouvé seulement par titre et auteur, il reçoit une **suggestion** sur
  sa fiche (« Ce livre est maintenant dans le catalogue ») qu'un membre accepte ou refuse ; une
  œuvre refusée n'est plus proposée. Sans auteur, rien n'est proposé.
- Relier un livre déplace ce qui tient à l'œuvre (`custom:` → `ol:`) : statuts de lecture (le plus
  avancé l'emporte), avis, prêts, refus de demande d'emprunt. La photo de couverture prise par
  l'utilisateur reste. Tous les exemplaires du même livre personnel sont reliés ensemble.
- La fonction cherche avec la clé parente des jetons (action `search`) : la clé backend n'a pas le
  droit de chercher.
- Essayé en local le 2026-12-13 sur le catalogue de 2 M de livres : Germinal relié par ISBN, Le Petit
  Prince a reçu sa couverture, L'Étranger a reçu une suggestion, acceptée dans l'app.
- Déployé le 2026-12-13 sur le projet distant (migration, fonction `refresh-catalogue`, job à 3 h 17).
  Premier passage : 4 livres revus (2 personnels, 2 sans couverture), aucune erreur, rien de
  nouveau. Chems et Coupables n'ont qu'une édition, sans couverture ; « Comme si j'étais seul » est
  au catalogue mais sans auteur, donc pas proposé.
- Build 7 (couvertures générées, carte de suggestion) envoyé sur TestFlight le 2026-12-13.
- Reste : lancer aussi un passage après chaque mise à jour mensuelle du catalogue.

## Scans rejoués pour mesurer le scan (demandé le 2026-12-13)

- Chaque scan de bibliothèque est gardé pour être rejoué : `pnpm eval:scan --pull-scans` copie les
  scans du projet distant (photos, texte lu par l'iPhone, lectures, candidats, choix de
  l'utilisateur) dans `eval/scans/`, hors de git (le dépôt est public). Rien ne supprime les photos
  du bucket `scans`.
- Objectif de l'utilisateur : 90 à 95 % des livres réglés du premier coup. Le scan de toute sa
  bibliothèque (28 photos, 276 livres) en réglait 38 %.
- Rapprochement corrigé (auteurs absents ou dans une autre écriture, numéros de tome, doublons sans
  auteur, mentions entre parenthèses) : 62,7 % ajoutés sans question, justesse 98,3 %, mesurés sur
  des listes provisoires d'Opus 5.5 à relire. Déployé le 2026-12-13 (`scan-shelf` et
  `refresh-catalogue` l'utilisent).
- Un modèle dans la boucle pour les livres incertains (`--resolve`) monte à 65 % avec Sonnet 5.5,
  68,5 % avec Opus 5.5. Pas encore branché dans `scan-shelf`.
- Le plafond est le catalogue : un tiers des livres de l'utilisateur n'est pas dans Open Library.
  Détail et chiffres dans `docs/SCAN-CALIBRATION.md`.
- Décidé le 2026-12-13 : une tranche absente du catalogue mais bien lue (confiance ≥ 0,8, titre
  complet) est ajoutée d'office comme livre personnel, dans la section « Hors catalogue » de la
  revue, cochée par défaut. 73,2 % des livres réglés sans question avec le rapprochement seul ; 83 %
  si le modèle dans la boucle (Opus 5.5) est branché et que ses « aucun » bien lus deviennent aussi
  des livres personnels. Côté app seulement : rien à déployer pour cette partie.
- Le modèle dans la boucle est branché dans `scan-shelf` (2026-12-13, `RESOLVE_MODEL`, Opus 5.5 par
  défaut) : ses « aucun » deviennent des livres non trouvés, ajoutés comme livres personnels s'ils
  sont bien lus (83 % mesurés). Déployé le 2026-12-13 (`scan-shelf` version 6, Opus 5.5 par défaut).
- Avec les œuvres de la BnF (mesuré avant leur envoi, `EVAL_EXTRA_MEILI_URL`) : 234 livres sur 276
  au catalogue au lieu de 186 ; 82,2 % réglés sans question avec le rapprochement seul, environ
  89 % avec Opus dans la boucle une fois corrigées les erreurs de la liste provisoire.

## Éditions de la BnF (demandé le 2026-12-13)

- Source : dumps RDF de data.bnf.fr (Licence Ouverte, mention de la source obligatoire), fichiers
  du 2026-12-07. Commandes `pnpm ingest bnf-download`, `bnf-build`, `bnf-authors`, `bnf-push`
  (voir le README de `scripts/ingest-openlibrary`).
- Mesuré : 4 053 430 notices BnF ont un ISBN valide ; 2 117 526 sont déjà dans le catalogue ;
  1 905 889 éditions sont nouvelles, dont 1,46 M en français et 1,38 M parues depuis 2000.
- Leur fiche a la clé `BNF` + nom ARK de la notice (`BNFcb485575832`) et pas d'`edition_id`.
- **Rattachées à une œuvre Open Library** quand le titre et un auteur sont les mêmes (sans casse,
  accents ni ponctuation) : 198 018 éditions, 133 988 œuvres, 203 388 ISBN. La fiche prend les
  auteurs, la popularité et la meilleure couverture de l'œuvre.
- **Œuvres que seule la BnF décrit** (décidé le 2026-12-13, « envoie tout ») : 1 707 871 éditions,
  1 530 209 œuvres, 1 754 796 ISBN. Les éditions de même titre et de même auteur partagent une
  œuvre, dont l'identifiant est `BNF` + 16 chiffres hexadécimaux + `W`, calculé à partir du titre
  et de la notice de l'auteur : le même livre garde son identifiant d'une construction à l'autre.
  Pas de couverture (l'app en dessine une). Cet identifiant va là où allait celui d'Open Library :
  la colonne reste `ol_work_id` et la clé d'œuvre `ol:<id>`, qui veulent désormais dire « œuvre du
  catalogue » (`WORK_ID_REGEX` côté TypeScript, `private.is_catalogue_work_id` côté base,
  migration `20261213100000_bnf_works`).
- **Noms d'auteurs** : data.bnf.fr ne publie que les auteurs qui ont une page ; 227 232 auteurs
  des nouvelles éditions n'y sont pas (Mohamed Mbougar Sarr, par exemple). `bnf-authors` les
  demande à l'API SRU du catalogue de la BnF : 227 114 noms trouvés en 50 minutes, 118 inconnus.
  Avant, 614 598 éditions sortaient sans auteur ; il en reste 264 713, dont la notice ne cite
  aucun auteur. 14 305 éditions de plus ont trouvé leur œuvre Open Library.
- **En ligne** (2026-12-13) : les 198 018 éditions rattachées à une œuvre Open Library sont
  dans l'index (51 801 297 fiches ; 183 713 envoyées en 20 min 46, puis 14 315 après les noms
  d'auteurs). L'ISBN de l'édition Pocket 2025 de « Et si c'était vrai » y est trouvé en 3 ms, et
  « La plus secrète mémoire des hommes » y a gagné trois éditions de poche.
  La build 7 les lit telles quelles : leur `id` est celui d'Open Library. Les œuvres BnF ne sont
  chargées qu'en local (3 905 889 fiches) : « La plus secrète mémoire des hommes » y sort une
  fois, avec son auteur, et l'ISBN 9782889118076 (« Les régimes, c'est fini ! ») y est trouvé.
- **Déploiement** (2026-12-13) : PR 5 fusionnée. Le déploiement automatique échoue (l'environnement
  GitHub `production` n'a ni secrets ni variables) : migration `20261213100000_bnf_works` et 7
  fonctions déployées à la main, build 9 construite en local (`eas build --local`, le quota
  gratuit de builds iOS EAS est épuisé jusqu'au 1er janvier) et envoyée sur TestFlight.
- **Œuvres BnF en ligne** (2026-12-13, après installation de la build 9) : 1 707 871 fiches
  envoyées en 1 h 05, aucune tâche en échec ; l'index compte 53 509 168 fiches. L'ISBN
  9782889118076 renvoie « Les régimes, c'est fini ! » (Céline Touati), validé par le schéma de
  l'app. Une recherche tapée a pris 1,4 s juste après l'indexation, à revérifier à froid.
- Limite : une œuvre BnF change d'identifiant le jour où Open Library la décrit (ses éditions
  passent sous l'identifiant Open Library). Les exemplaires déjà ajoutés gardent l'ancien, avec
  leur titre, leurs auteurs et leur couverture ; rien ne les redirige encore.

## Classification des œuvres : codes Thema dérivés (décidée le 2026-12-13)

- L'index ne portait aucune classification. Les œuvres reçoivent des codes **Thema** (la
  classification internationale de la librairie, EDItEUR, version 1.7), sur un ou deux caractères
  (`FF` policier, `NH` histoire, `YF` fiction jeunesse), trois pour les bandes dessinées : `XAD`
  BD européenne, `XAK` comics américains, `XAM` manga, `XAB` roman graphique. Le pays qui suit
  741.59 dans la Dewey donne la tradition (741.5952 Japon, 741.5944 France). Dewey range les savoirs et met tout le
  roman français en 843 ; Thema range les rayons.
- Aucune source ne fournit Thema : les codes sont dérivés à l'ingestion de la Dewey, de la cote
  Library of Congress (LCC) et des sujets Open Library. La table de correspondance est dans
  `packages/shared/src/thema.ts`, à réutiliser pour la BnF. Les signaux bruts restent disponibles
  (`dewey` et `lcc` dans les documents, sujets dans la base de staging) pour recalculer.
- Les codes sont indépendants de la langue : l'app les traduit (table en base ou dans l'app).
- Les documents du catalogue portent `thema` (3 codes au plus, le plus parlant d'abord), `dewey`
  et `lcc`. `thema` n'est pas filtrable dans le catalogue : chaque champ filtrable coûte du disque.
- Mesuré sur les dumps du 2026-11-30 (42 129 112 œuvres) : 49 % ont des sujets, 13 % une Dewey,
  39 % une LCC. Après dérivation, 45 % des œuvres ont un code Thema, 53 % de celles qui ont une
  édition française, 77 % des œuvres de popularité ≥ 0,2 et 96 % des œuvres françaises de
  popularité ≥ 0,4. Le build complet passe de 4 min 25 s à 8 min 38 s.
- Open Library range les adaptations avec l'œuvre adaptée : le sujet « Manga » d'une seule édition
  manga de _La Lettre écarlate_ se retrouve sur le roman. Un sujet BD ne compte donc que si la
  Dewey ou la cote ne disent pas autre chose (avant ce garde-fou, _Du côté de chez Swann_ et des
  Agatha Christie sortaient en BD). Les adaptations qui sont des œuvres à part restent des BD, à
  juste titre.
- Limites connues : les genres viennent des sujets Open Library, parfois faux (_Marelle_ classé
  thriller, _L'Attrape-cœurs_ fiction jeunesse) ; les sujets des éditions ne sont pas lus.
- Reconstruit le 2026-12-13 (8 min 09, mêmes 51 603 279 fiches) : 25 345 113 fiches ont un code
  Thema, 25 352 649 ont une catégorie, une Dewey ou une cote. « Le Petit Prince » : `FM`, `FN`,
  Dewey 843.912.
- Fiches BnF : une édition rattachée à une œuvre Open Library prend les catégories de l'œuvre
  (130 660 éditions sur 198 018). Les œuvres que seule la BnF décrit n'en ont pas : le dump des
  éditions ne porte aucune Dewey, seulement des sujets RAMEAU (vedettes françaises que les tables
  Thema ne lisent pas). Pistes : la Dewey des notices (zone 676) par l'API SRU du catalogue,
  environ 6 h pour 1,7 M notices au rythme de `bnf-authors`, ou une table RAMEAU → Thema.
- Rechargement en ligne sans renvoyer les fiches entières : `push --fields thema,dewey,lcc` envoie
  la clé et ces trois champs en mise à jour partielle, pour les seules fiches qui en ont un.
  @@ONLINE@@
- Reste : porter la catégorie dans la bibliothèque (`exlibris_library`, base Supabase) et
  l'afficher dans l'app avec ses libellés français.

## Mise à jour du catalogue (demandée le 2026-12-13)

- `pnpm ingest:cloud refresh` enchaîne tout ce qu'un mois demande : dumps Open Library et BnF,
  reconstruction, noms d'auteurs manquants. Il compare ensuite les fiches avec la « référence » de
  l'index (clé + empreinte de chaque fiche envoyée), n'envoie que les nouvelles et les modifiées,
  supprime les disparues, puis remplace la référence. Il reprend où il s'est arrêté.
- Garde-fous avant tout envoi : clés en double, clé ou identifiant d'œuvre refusé par l'app (une
  nouvelle forme d'identifiant exige d'abord une build installée), plus de 2 % de suppressions.
  `--dry-run` montre ce qui changerait.
- Testé le 2026-12-13 sur un index local jetable avec les vraies données : plan exact (500
  nouvelles, 1 000 modifiées, 30 disparues simulées), envoi, suppressions, puis plus rien à
  envoyer au second passage. Calcul des empreintes et plan : 1 min 30 environ.
- Reste : poser la référence de l'index en ligne (après l'envoi des catégories, en vérifiant un
  échantillon de fiches), puis lancer `refresh` chaque mois (tâche planifiée sur le Mac, à
  décider) ; ajouter les autres sources gratuites (voir « Sources d'ISBN ») et la Dewey BnF par
  SRU.

## Sources d'ISBN : le français d'abord (décidé le 2026-12-25)

Aucun registre public ne liste tous les ISBN. Le
[Global Register of Publishers](https://grp.isbn-international.org/) ne relie que des préfixes à des
éditeurs, sans les livres. Il faut donc réunir des catalogues. **Priorité aux livres en français** ;
les autres sources sont gardées ici comme idées.

Sources francophones, dans l'ordre proposé (vérifiées le 2026-12-25, rien n'est encore importé) :

| Source                                                                                                       | Accès                                    | Constat                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BnF, dumps data.bnf.fr                                                                                       | Licence Ouverte                          | Déjà importée ; `refresh` à lancer chaque mois                                                                                                                                            |
| BAnQ, [Documents publiés au Québec](https://www.donneesquebec.ca/recherche/dataset/documents_publies_quebec) | CSV de 88 Mo, CC-BY 4.0 (source à citer) | Livres avec ISBN publiés au Québec depuis 2010, fichier du 2026-10-25, mise à jour suspendue par BAnQ. Sur 100 ISBN français tirés au hasard, 39 ne sont ni dans Open Library ni à la BnF |
| BnF, API SRU                                                                                                 | À la demande, 1,6 à 4,3 s par appel      | Pour un ISBN absent de l'index, avant Google Books : livres parus depuis le dernier dump                                                                                                  |
| SUDOC, `isbn2ppn`                                                                                            | À la demande, 0,2 s                      | Trouve les deux ISBN essayés ; il faut un second appel pour la notice. Extraction en masse sous convention avec l'ABES                                                                    |
| Bibliothèque nationale suisse, SRU Helveticat                                                                | À la demande, 0,8 s                      | Trouve l'ISBN suisse essayé ; licence à vérifier                                                                                                                                          |
| KBR (Belgique), OAI-PMH                                                                                      | Dublin Core                              | Licence et présence des ISBN à vérifier                                                                                                                                                   |

Limite de la mesure BAnQ : l'échantillon vient des 2 000 premières lignes, presque toutes de 2010, et
compare avec les API en ligne, pas avec notre index. À refaire sur le fichier entier avant d'importer.

Idées pour plus tard, hors français :

- [DNB](https://data.dnb.de/DNB/) (Allemagne) : 40,1 M notices, CC0, 13 Go en MARC 21, dump du
  2026-10-13. La plus grosse source libre ; demande un lecteur MARC.
- [BNE](https://bne.es/en/profiles/librarians/record-supply) (Espagne) : CC0, taille à mesurer.
- [B3Kat](https://www.bib-bvb.de/en/web/b3kat/open-data) (Bavière, Berlin) : plus de 27 M notices,
  CC0, recoupe sans doute beaucoup la DNB.
- Library of Congress (MDSConnect) : 25 M notices, mais figées en 2016 et sans doute déjà en grande
  partie dans Open Library.
- [ISBNdb](https://isbndb.com/isbn-database) : payant (dès 14,99 $ par mois), annonce 123 M livres ;
  vérifier le droit de stocker les résultats.
- Écartée : la liste d'ISBN d'Anna's Archive, en partie extraite de WorldCat (procès d'OCLC).

Pour choisir la suite : noter les ISBN que `isbn-lookup` ne trouve pas, et compter par pays
(978-2 pour le français, 978-3 pour l'allemand…).

### Nouveautés de la BnF chaque semaine (demandé le 2026-12-25)

- `pnpm ingest bnf-update` lit dans l'API SRU de la BnF les notices créées ou modifiées depuis 14
  jours et ajoute à l'index les livres qui manquent, sans dump ni reconstruction. Détails dans le
  README de `scripts/ingest-openlibrary`.
- Lancé chaque lundi par GitHub Actions (`bnf-weekly.yml`), pas par une Edge Function : lire une
  semaine de notices prend presque deux minutes, trop près de la limite de durée de Supabase.
- Les notices **modifiées** comptent autant que les créées : la BnF ouvre la notice à l'annonce du
  livre, puis ajoute l'ISBN ou relie l'auteur des semaines plus tard. Un livre déjà ajouté est
  complété sans changer d'œuvre.
- Essayé le 2026-12-25 sur un index jetable (notices du 18 au 25 décembre) : 603 notices avec ISBN,
  602 ajoutées, 1 complétée, rien à faire au second passage. Simulation sur l'index en ligne depuis le 1er décembre : 13 875
  notices avec ISBN, 11 534 livres à ajouter, 354 à compléter. Aucun envoi en ligne pour l'instant.
- Reste : créer les secrets GitHub, puis un premier passage depuis le 2026-10-26, date des données
  BnF en ligne (`bnf_dump_date`).

## Listes de lecture et vue « Par auteur » (demandées le 2026-12-13, issues #9 et #10)

- **Une liste contient des œuvres, pas des exemplaires** : un club de lecture peut viser un livre
  que la maison n'a pas encore. Chaque livre garde un instantané (titre, auteurs, couverture) pour
  s'afficher sans le catalogue. Tables `reading_lists` et `reading_list_items`, accès réservé aux
  membres de la bibliothèque (RLS), au plus 200 listes par bibliothèque et 1 000 livres par liste.
- **Listes de la bibliothèque seulement** dans cette première version : tous les membres les voient
  et les modifient. Le partage avec des amis d'autres bibliothèques reste une question ouverte.
- **Séries à la main** : « Ajouter ces livres à une liste » depuis la page d'un auteur, ou le choix
  de plusieurs livres de la bibliothèque, suffit pour l'instant. Pas de série automatique.
- **Pas d'ordre manuel** (décidé le 2026-12-14) : une liste s'affiche soit par date d'ajout, le
  plus récent d'abord, soit par titre de A à Z. Le choix vaut pour toutes les listes et reste sur
  l'appareil. « Modifier » ne sert plus qu'à retirer des livres. L'ajout passe par
  `add_reading_list_items`, qui ignore les livres déjà présents. Quand un livre personnel est relié
  au catalogue, ses entrées de liste suivent la nouvelle œuvre.
- La page d'une liste montre pour le profil actif ce qui est lu et où est chaque livre (à la
  maison, prêté, donné, absent de la bibliothèque).
- **Vue « Par auteur »** : troisième mode de la bibliothèque, auteurs triés par nom de famille avec
  un index A–Z, page par auteur. Les particules minuscules (« de », « van ») ne comptent pas dans le
  tri, les préfixes en majuscule (« Le », « Du ») si. Les graphies d'un même auteur sont regroupées
  (« J.K. Rowling » et « JK Rowling »). Le tri et le regroupement se font dans l'app, sur les livres
  affichés : recherche et filtres s'appliquent aussi à cette vue.
- Déployé le 2026-12-14 (migration en production, build 10 sur TestFlight). Reste : essayer
  l'ajout depuis la recherche du catalogue en ligne (elle n'est pas disponible en local).

## Liste d'envies et modification par lot (demandées le 2026-12-14)

- **Une liste d'envies par bibliothèque** : une liste de lecture de type `wishlist`, créée à la
  première visite (`ensure_wishlist`). Les membres en modifient les livres mais ne peuvent ni la
  renommer ni la supprimer (règles RLS restrictives).
- **Les amis la voient** quand ils voient la bibliothèque (`friends_visibility = 'friends'`), en
  lecture seule, par `friend_wishlist`. Ils ne voient pas les autres listes. Le profil d'un ami
  affiche le nombre d'envies et sa bibliothèque un bouton « Leurs envies ».
- **Un livre sort de la liste d'envies quand la bibliothèque en reçoit un exemplaire** (déclencheur
  sur `copies`), qu'il vienne d'un achat, d'un cadeau ou d'un scan.
- On ajoute une envie par la recherche du catalogue (pas les livres déjà dans la bibliothèque) ou
  par « Ajouter à mes envies » sur le livre d'un ami. La liste d'envies n'apparaît pas dans la
  feuille « Ajouter à une liste ».
- **Modification par lot** : bouton de sélection dans la bibliothèque (grille et liste, pas la vue
  par auteur). Les livres choisis peuvent recevoir un statut de lecture pour le profil actif
  (`set_read_status_many`, 500 livres au plus, une date de lecture déjà connue est gardée) ou aller
  dans une liste.
- Déployé le 2026-12-14 avec les listes de lecture (build 10 sur TestFlight).

## Cache de couvertures (demandé le 2026-12-14)

- Les couvertures du catalogue sont copiées dans le bucket public Supabase `catalogue-covers` la
  première fois qu'un utilisateur en a besoin (`id/{cover_id}-{M|L}.jpg`, `isbn/{isbn13}-{M|L}.jpg`).
  L'app lit le bucket directement (aucun appel de fonction une fois l'image en cache), sinon
  appelle la fonction `cover`, qui va chercher l'image, la range dans le bucket et la renvoie ;
  en dernier recours, la couverture générée.
- Sources, dans l'ordre : Open Library par identifiant de couverture, puis par ISBN (libre de
  réutilisation). Écartées : Google Books et Amazon (leurs conditions interdisent de stocker les
  images). En attente : le service de couvertures de la BnF (droits à vérifier), Wikimedia
  Commons (avec Wikidata), les photos de couverture prises par les utilisateurs.
- Une couverture introuvable est notée (`public.cover_misses`, service role seul) et redemandée
  au bout de 30 jours ; une source en panne n'est pas notée. Le bucket est public : il ne contient
  que des images de catalogue que chacun peut déjà télécharger à la source ; les couvertures des
  livres personnels restent dans le bucket privé `covers`.
- Les URL Open Library enregistrées sur les exemplaires, prêts et critiques ne changent pas
  (règle `private.public_cover`) : l'app les redirige vers le cache à l'affichage. Les fiches
  sans couverture mais avec un ISBN (presque toutes les fiches BnF) en reçoivent une quand Open
  Library en a une pour cet ISBN.
- Mesures du 2026-12-14 : 31 % des fiches du catalogue ont un identifiant de couverture, 6 % des
  fiches BnF, 60 % des 10 000 livres français les plus populaires. Essai local : premier appel
  0,25 à 4 s (Open Library), puis lecture directe dans le bucket ; un ISBN inconnu répond 404 en
  6 ms au second appel.
- Reste : déployer (migration, fonction `cover`), puis une build pour que l'app passe par le cache.

## Interface simplifiée (demandée le 2026-12-14)

L'app était jugée trop chargée ; la marque devait être plus présente. Maquettes : canvas « Ex-libris
— simpler UI proposal ». Remplace la maquette d'accueil du 2026-12-12 et précise la navigation du
2026-12-11.

- **Accueil** : la bibliothèque est l'écran. En haut, Bouquin et « Ex-libris » (le nom de la
  bibliothèque dessous ouvre toujours le sélecteur), le **+** et l'avatar, qui restent dans la barre
  du haut (un bouton flottant a été proposé puis refusé). Dessous : la recherche, trois raccourcis
  (Tous, À lire, Prêtés), le tri et un seul bouton d'options (affichage, filtres, sélection). Le
  gros titre, les pastilles, « Ta pile à lire », les listes et « Rangés récemment » quittent
  l'accueil. Une seule carte reste : « Tu lis », avec le livre en cours et « Terminé ».
- **Liste par défaut**, et non grille ; le choix de l'affichage est toujours gardé. Une ligne montre
  la couverture, le titre, l'auteur, et où est le livre s'il n'est pas à la maison ; le statut de
  lecture et l'emplacement sont sur la fiche.
- **Tri** : par titre (défaut, sans l'article : « L'Étranger » à E), par nom d'auteur ou par date
  d'ajout. Une recherche garde l'ordre de pertinence.
- **La recherche par photo** (« est-ce que je l'ai ? ») est dans le champ de recherche de
  l'accueil, plus dans Ajouter.
- **Fiche livre** : couverture, un seul contrôle de statut, un bouton « Prêter ou donner », la
  carte « Ton avis » (étoiles et texte, se déplie pour écrire), puis des lignes qui se déplient sur
  place (emplacement, lecteurs de la maison, amis qui l'ont, histoire du livre) ; « Tes listes »
  ouvre l'ajout à une liste. Déplacer et retirer sont derrière « … ».
- **Ajouter** : le scan d'étagère d'abord, puis code-barres et recherche par titre, la saisie à la
  main en lien.
- **Profil** : photo, nom, bibliothèque active ; trois chiffres de lecture du profil actif (lus,
  lus cette année, à lire) ; quatre tuiles (Prêts, Listes, Envies, Amis) ; quelques lignes de
  réglages. La confidentialité a son écran. « Qui lit ? » n'apparaît que si la bibliothèque a un
  profil sans compte.
- **Photo de profil** : bucket public `avatars` (`{user_id}/{uuid}.jpg`, JPEG carré de 512 px),
  URL publique dans `profiles.avatar_url` ; une chaîne vide retire la photo. Public parce que les
  amis et les invités la voient sans URL signée ; le nom de fichier est aléatoire. Les profils
  d'une bibliothèque n'ont pas encore de photo (seulement le compte, les amis et les personnes
  trouvées).
- **Bouquin bouge** et sort des seuls moments clés : il cligne des yeux dans l'en-tête de
  l'accueil, s'ouvre et se referme pendant un chargement, suit les tranches des yeux pendant un
  scan, saute à la fin d'un scan, dort sur une recherche sans résultat, et salue au lancement
  (l'écran natif, puis un saut, un sourire et le nom). Tout est immobile avec « Réduire les
  animations ». Fait avec `Animated` et react-native-svg, sans nouvelle dépendance.
- Reste : pousser la migration `20261214120000_avatars` en production, puis une build (les
  textes d'autorisation de l'appareil photo et de la photothèque mentionnent la photo de profil).

## Questions ouvertes

- **Listes partagées entre amis** : laisser un ami d'une autre bibliothèque voir ou suivre une liste
  (club de lecture entre maisons) ?
- **Œuvres BnF reprises par Open Library** : faire suivre les exemplaires par la vérification
  quotidienne du catalogue ?
- **Calibrage du scan** : plan dans [SCAN-CALIBRATION.md](SCAN-CALIBRATION.md). Clé AI Gateway
  fournie et outillage prêt le 2026-12-11 ; il manque les photos annotées.
- **Popularité** : enrichir avec les dumps `ratings` et `reading-log` d'Open Library ?
- Nom définitif, modèle de vision par défaut et coût par scan, Android (voir le brief).
