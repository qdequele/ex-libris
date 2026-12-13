# Plan : calibrer le scan d'étagères

Le scan est la promesse centrale de l'app, et le seul critère de sortie de la Phase 2 qui n'est
pas vérifié. Aujourd'hui la lecture des photos est simulée ; les seuils du rapprochement avec le
catalogue ont été réglés à la main sur des cas inventés. Ce plan dit ce qu'il faut fournir, ce qui
sera construit, ce qui sera mesuré et ce qui en sortira.

## Objectif

Sur de vraies photos d'étagères, avec le catalogue de production (Cinemax, 2,4 millions d'œuvres) :

| Mesure    | Cible               | Définition                                                                                             |
| --------- | ------------------- | ------------------------------------------------------------------------------------------------------ |
| Rappel    | ≥ 85 %              | livres de la photo retrouvés (« trouvé » juste, ou « à préciser » avec la bonne œuvre parmi les choix) |
| Précision | ≥ 95 %              | livres marqués « trouvé » qui sont bien sur la photo                                                   |
| Débit     | 150 livres < 10 min | de la première photo à la validation de la revue, dans l'app                                           |

Et trois décisions : le modèle de vision par défaut et son repli, les seuils du rapprochement, le
coût par photo.

## Ce qu'il te faut fournir

1. ~~Une clé AI Gateway~~ : **fournie** (le 2026-12-11), `GATEWAY_API_KEY` dans le `.env.local` de
   la racine (ignoré par git), vérifiée (le Gateway l'accepte). Penser à lui mettre un budget plafonné
   dans la console du Lab : 50 $ suffit largement pour tout le plan (voir « Coût »).
2. **15 à 20 photos d'étagères**, prises avec l'iPhone comme un utilisateur le ferait, posées dans
   `eval/shelves/` (les images sont ignorées par git). Varier :
   - la lumière (jour, soir, lampe), l'angle (de face, un peu de biais) ;
   - les dos fins, les livres couchés, les piles, deux rangées sur une même photo ;
   - les langues (français, anglais, au moins une autre), les poches, les beaux livres, la BD ;
   - quelques livres hors catalogue (livres de famille, petits éditeurs) : ils comptent aussi.
     Environ 30 à 40 livres par photo, comme une vraie étagère.
3. **La liste des livres de chaque photo** (l'« annotation »). Pour t'éviter de tout taper : je
   fais une première liste avec le modèle le plus fort (Opus 5.5), photo par photo, et tu la
   corriges en regardant la photo : ajouter les oubliés, corriger les titres, retirer les inventés.
   Compter 5 minutes par photo. Cette relecture est la partie qui compte le plus : une erreur
   d'annotation fausse les mesures.

Les annotations listent des livres de ta maison : `eval/shelves/` les garde hors de git (photos,
annotations, brouillons et réponses gardées), le dépôt étant public.

## L'outillage (fait le 2026-12-11)

`pnpm eval:scan` (mode d'emploi dans `scripts/eval-scan/README.md`) :

1. **Réponses du modèle gardées** : `--save-vision` enregistre la réponse de chaque tuile (par
   photo, modèle et version du prompt, dans `eval/shelves/.cache/vision`) ; `--from-vision` les
   relit sans clé ni appel. Une photo remplacée ou un découpage changé fait échouer la relecture
   plutôt que de noter de vieilles réponses.
2. **Modèle en ligne de commande** : `--model` ; un modèle nommé est mesuré seul, sans repli.
3. **Seuils réglables** : `classifyMatch` prend ses seuils en paramètre (l'app garde les valeurs
   actuelles). `--sweep` essaie 1 125 réglages des seuils de « trouvé », garde ceux qui tiennent
   95 % de précision et retient celui qui trouve le plus de livres sans choix à faire ; puis 9
   réglages des seuils de « à préciser » pour le rappel. `--write-thresholds` l'écrit dans un
   fichier, `--thresholds` le relit.
4. **Le vrai catalogue** : `EVAL_MEILI_URL` / `EVAL_MEILI_KEY` dans le `.env.local` de la racine
   pointent sur Cinemax (clé de recherche seule, la même que celle des tenant tokens).
5. **Brouillons d'annotation** : `--draft-annotations` (Opus 5.5 par défaut), réponses gardées, donc
   la mesure d'Opus est ensuite gratuite.
6. **La clé** : `VISION_API_KEY`, sinon `GATEWAY_API_KEY` du `.env.local` de la racine ; de ce
   fichier l'outil ne lit que ces noms, pas la clé d'administration de l'ingestion.
7. **Le rapport** : rappel au total et sur les seuls livres que le catalogue contient (l'outil le
   vérifie pour chaque livre annoté), précision, part des livres ajoutés sans choix, oubliés et
   « trouvé » à tort un par un, appels, jetons et temps du modèle par photo.
8. **Le tiers mis de côté** : `--split train|holdout`, fixé par le nom de chaque photo (une photo
   ne change jamais de groupe quand on en ajoute).

Ajouté le 2026-12-12 : `--whole-photo` (la photo entière réduite à 1568 px, en un appel) et
`--apple-ocr` (le texte lu par la reconnaissance d'Apple, avec sa position, ajouté au prompt ; sur
le Mac, outil Swift compilé à la première utilisation). Les deux se combinent, et les réponses de
chaque façon de demander sont gardées à part.

Vérifié : tests sur les réponses simulées, parcours complet sur une photo de synthèse (sauvegarde,
relecture, réglage, brouillon) et un vrai appel à `anthropic/claude-haiku-5-5` via le Gateway,
rapproché sur Cinemax.

## Premiers constats (2026-12-11, 7 photos, brouillons Opus 5.5)

- **Coût des brouillons** : 84 appels (12 tuiles par photo de 24 mégapixels), 293 000 jetons en
  entrée et 58 000 en sortie, 3 min 30 en tout.
- **Le découpage en tuiles double les livres hauts.** Une photo en portrait est coupée en 4 rangées :
  un dos traverse le bord de deux tuiles, la tuile du haut lit le titre (« One Piece 15 »), celle du
  bas l'auteur et le numéro (« ON... 15 — Eiichiro Oda »). La fusion n'assemble deux morceaux que si
  leurs textes concordent : sur la photo IMG_7529 (20 livres), le brouillon en liste 39. C'est une
  erreur du scan lui-même, pas seulement des brouillons : l'utilisateur verrait les doublons dans la
  revue.
- **Un premier essai de correction** (assembler deux morceaux coupés alignés dans la même colonne,
  quels que soient leurs textes) ramène les 239 lignes à 134 mais perd des livres : la boîte fusionnée
  s'élargit et happe des voisins, et les boîtes de deux tuiles voisines sont décalées d'environ une
  demi-largeur de dos. Piste retenue : apparier les morceaux de part et d'autre de chaque bord de
  tuile dans l'ordre de l'étagère (les dos gardent leur ordre d'une tuile à l'autre), puis mesurer
  avec les annotations. Annulé en attendant ; les brouillons gardent donc des doublons à supprimer.
- **Quatre modèles sur les 7 photos, avant annotation** (réponses gardées ; coût réel relevé dans
  l'usage du Gateway). « Fragments » : lignes de moins de 6 lettres ou coupées par « … ».

  | Modèle           | Coût par photo | Lignes lisibles | Fragments | Illisibles | Numéros de One Piece lus |
  | ---------------- | -------------- | --------------- | --------- | ---------- | ------------------------ |
  | Opus 5.5         | 0,33 $         | 239             | 102       | 37         | 22 morceaux sur 22       |
  | Sonnet 5.5       | 0,15 $         | 270             | 89        | 27         | 14 sur 15                |
  | Haiku 5.5        | 0,01 $         | 274             | 117       | 47         | 7 sur 21                 |
  | Gemini 3.8 Flash | —              | —               | —         | —          | —                        |

  Gemini 3.8 Flash a échoué sur 6 photos sur 7 (HTTP 429 et 503 du Gateway) : à refaire plus tard.
  Sonnet lit autant qu'Opus pour moins de la moitié du prix ; Haiku perd les numéros de tome. À
  confirmer avec les annotations.

- **Le rapprochement est le goulot, pas le modèle** : quel que soit le modèle, 14 à 21 lignes
  seulement sont « trouvé » d'office, et plusieurs à tort, sur des titres courts ou génériques
  (« Last Man 2 » → Mary Shelley, « Clair Obscur: Expédition 33 » → Cocteau, « STAN » → Stan
  Collymore). One Piece est rangé sous un nom d'auteur en japonais dans le catalogue.
- **La reconnaissance de texte d'Apple** (Vision, sur l'appareil, essayée sur le Mac) lit presque
  tous les dos imprimés normalement de IMG_7528, titre et auteur, sur la photo entière et en 0,3 s,
  sans tuiles ni doublons ; elle rate les numéros de tome stylisés et les logos de IMG_7529. Piste :
  elle d'abord, gratuitement et sans envoyer la photo, le modèle de vision pour le reste. Demande un
  module natif (pas Expo Go) et un regroupement des lignes par dos.
- **Photo entière en un appel, avec ou sans le texte d'Apple** (2026-12-12, 3 photos : IMG_7528,
  IMG_7529, IMG_7533). Photo réduite à 1568 px, un seul appel, sans tuiles :
  - Sans tuiles, plus de doublons, et Haiku seul lit les 15 numéros de One Piece (7 sur 21 en
    tuiles) : le découpage lui ôtait le contexte. 10 à 20 s par photo, environ 0,2 centime avec
    Haiku, 3 centimes avec Sonnet, contre 1 et 15 centimes en tuiles.
  - Le texte d'Apple joint à la photo aide sur les étagères simples (orthographe exacte des
    auteurs, moins de dos illisibles) ; Sonnet s'en sert très bien (Kaamelott 1 à 6 numérotés,
    auteurs complets). Haiku, lui, s'y perd sur l'étagère de BD : il fait des livres de lignes
    d'auteur (« Astier & Dupré » cinq fois, « BAJRAM ») et recopie les erreurs (« Uiuès » pour Vivès).
  - Limite : ces photos montrent une étagère de 20 à 40 livres. Une bibliothèque entière en une
    photo à 1568 px serait illisible ; il faudrait guider la prise de vue (une étagère par photo).
- **7 photos** au lieu de 15 à 20 : une seule (IMG_7530) tombe dans le tiers mis de côté.

## Les mesures (avec la clé et les photos)

1. **Deux groupes** : deux tiers des photos servent au réglage (`--split train`), un tiers est mis
   de côté pour vérifier à la fin (`--split holdout`). Sans ce tiers, on règle les seuils sur les mêmes photos qu'on mesure, et les
   chiffres sont trop beaux.
2. **Comparaison de modèles**, sur les photos de réglage, réponses gardées :
   - `anthropic/claude-sonnet-5-5` (défaut actuel) ;
   - `openai/gpt-5.5` (repli actuel) ;
   - `anthropic/claude-haiku-5-5` et `google/gemini-3.8-flash` (moins chers, plus rapides) ;
   - `anthropic/claude-opus-5-5` (le plafond de qualité, pour savoir ce qu'on laisse).
     Pour chacun : rappel et précision avec les seuils actuels, jetons, coût et temps par photo.
   - Pour les meilleurs : en tuiles, photo entière (`--whole-photo`), et chacune avec le texte
     d'Apple (`--apple-ocr`).
3. **Réglage des seuils** sur les réponses gardées des deux ou trois meilleurs modèles.
4. **Vérification** sur le tiers mis de côté, une seule fois, avec le modèle et les seuils retenus.
   Si les cibles ne tiennent pas, on regarde les erreurs avant de toucher à quoi que ce soit
   (prompt, découpage en tuiles, recherche dans le catalogue).
5. **Débit dans l'app** : la clé posée sur le projet distant (`VISION_API_KEY`,
   `VISION_PROVIDER=openai-compatible`), un import de 150 livres chronométré depuis le simulateur
   (photothèque) puis, avec TestFlight, depuis ton iPhone avec la caméra.

## Le scan de toute la bibliothèque (2026-12-13, 28 photos, 276 livres)

Tes scans sont gardés pour être rejoués : `pnpm eval:scan --pull-scans` les copie depuis Supabase
dans `eval/scans/` (ignoré par git), photos, texte lu par l'iPhone, lectures du modèle, candidats et
tes choix. `--from-scan` rejoue ce que l'app a lu sans rappeler de modèle : un changement du
rapprochement se mesure gratuitement sur de vrais scans.

La vérité est encore **provisoire** : listes écrites par Opus 5.5 (photo entière + texte de
l'iPhone), non relues, où Opus a ajouté les autres titres d'un livre (original, traduction) quand
un choix contesté était le bon. Elle oublie quelques livres et en tronque d'autres : les chiffres
bougeront d'un ou deux points après ta relecture.

| Variante (même lecture : Sonnet 5.5, photo entière + texte de l'iPhone) | Ajoutés sans question | Justesse |
| ----------------------------------------------------------------------- | --------------------- | -------- |
| Scan tel qu'il a tourné (ancien rapprochement)                          | 38 %                  | 94,6 %   |
| Rapprochement corrigé                                                   | 62,7 %                | 98,3 %   |
| + Sonnet 5.5 dans la boucle, avec ses propres recherches                | 65,2 %                | 97,3 %   |
| + Opus 5.5 dans la boucle, avec ses propres recherches                  | 68,5 %                | 96,9 %   |

Corrections du rapprochement (`packages/shared/src/scan-text.ts`, `scan-matching.ts`) :

- Un auteur absent du catalogue, ou écrit dans une autre écriture (井上雄彦 pour « KENTARO
  INOUE »), n'est plus un auteur différent : inconnu. C'était la première cause d'incertitude (78
  livres, dont une longue série de mangas).
- Un nombre seul en fin de titre est un numéro de tome (« Vagabond 22 » n'est pas « Vagabond 2 »).
- Une entrée du catalogue sans auteur et du même titre est un doublon du livre, pas un autre livre.
- Les mentions entre parenthèses ne comptent plus dans la comparaison des titres (« (French
  Edition) »).

Le modèle dans la boucle (`packages/shared/src/scan-resolve.ts`, `--resolve`) ne regarde que les
livres incertains : un appel texte par photo, quelques centimes. Ses choix comptés faux sont pour
la plupart des traductions justes (« L'Attrape-cœurs » est l'œuvre « The Catcher in the Rye ») : il fait
mieux que le score ne le dit.

L'OCR de Mistral (`mistral/mistral-ocr-4-1` sur le Gateway, `--mistral-ocr`) ne fait pas mieux
que la reconnaissance de l'iPhone : Sonnet 5.5 relisant les 28 photos avec le texte de Mistral règle
63,4 % des livres, contre 64,1 % avec celui de l'iPhone, à justesse égale (98,3 %). Mistral lit
2,5 fois moins de texte sur des tranches verticales, en tableaux, avec des numéros de tome faux, et
tourner la photo n'y change rien. On garde l'iPhone : gratuit, sur l'appareil, et meilleur ici.

Le prompt du modèle dans la boucle a été réécrit automatiquement (`src/optimize-prompt.ts`, deux
tours, Opus 5.5 réécrit d'après les erreurs, Sonnet 5.5 juge) : mieux sur les photos de réglage,
identique sur les photos mises de côté (93,8 % trouvés, 96,8 % justes, comme le prompt d'origine).
Le prompt d'origine reste. À refaire quand la vérité sera relue : les erreurs de la liste
provisoire faussent ce que la réécriture apprend.

**Le plafond est le catalogue** : 98 à 99 % des livres présents dans Open Library sont trouvés, mais
un tiers de tes livres n'y sont pas (BD et mangas récents, petits éditeurs, livres pratiques).

**Livres hors catalogue ajoutés d'office** (décidé le 2026-12-13) : une tranche que le catalogue
n'a pas, lue avec une confiance d'au moins 0,8 et un titre complet (sans « … »), est ajoutée comme
livre personnel sans question, dans une section « Hors catalogue » de la revue, cochée par défaut
(`readWellOutsideCatalogue`, `OUTSIDE_CATALOGUE_MIN_CONFIDENCE`). Si le catalogue l'accueille plus
tard, la vérification quotidienne propose de l'y relier (quand un auteur a été lu). Sur les 46 tranches non trouvées, 35 passent ce seuil, dont
31 sont des livres de la photo ; les autres sont un coffret de CD, une affiche, une revue mal lue.

| Sur les 28 photos (276 livres)                      | Ajoutés sans question | Livres perso justes |
| --------------------------------------------------- | --------------------- | ------------------- |
| Rapprochement corrigé                               | 62,7 %                | —                   |
| + livres hors catalogue bien lus                    | 73,2 %                | 85,3 % (34)         |
| + Opus 5.5 dans la boucle                           | 74,6 %                | 76,2 % (21)         |
| + Opus 5.5, « aucun » bien lu devient livre perso   | 83,0 %                | 86,3 % (51)         |
| + Sonnet 5.5, « aucun » bien lu devient livre perso | 80,4 %                | 85,7 % (49)         |

L'estimation de 89 % faite avant était trop haute : elle partait des lectures des brouillons, pas de
celles du scan. Le scan met 37 livres hors catalogue dans « À préciser », parce qu'un titre voisin
existe dans le catalogue ; seul le modèle dans la boucle sait dire qu'aucune proposition n'est le
livre. La dernière marche vers 90 % passe donc par lui, branché dans `scan-shelf`. Parmi les livres perso comptés faux, plusieurs sont de vrais livres que la liste provisoire a manqués, ce que la relecture des listes corrigera.

**Avec les œuvres de la BnF** (mesuré le 2026-12-13, avant leur envoi en ligne : catalogue de
production plus les œuvres `BNF…W` du catalogue local, `EVAL_EXTRA_MEILI_URL`) : 234 des 276
livres sont au catalogue, contre 186.

| Sur les 28 photos (276 livres), avec la BnF    | Ajoutés sans question | Justesse des rapprochés |
| ---------------------------------------------- | --------------------- | ----------------------- |
| Rapprochement + livres hors catalogue bien lus | 82,2 %                | 99,1 %                  |
| + Opus 5.5 dans la boucle                      | 84,8 % mesurés        | 94,9 % mesurés          |

Des 13 choix d'Opus comptés faux, 12 sont justes à la relecture : la liste provisoire abrège les
titres ou les écrit autrement, et oublie un livre. Corrigé, Opus règle environ 89 % des livres du
premier coup, avec une justesse au-dessus de 99 %. La relecture des listes reste à faire pour le
chiffrer exactement.

## Coût

Une photo de 12 mégapixels est découpée en 9 tuiles (12 au plus) : 9 à 12 appels au modèle par
photo. 20 photos × 5 modèles ≈ 1 000 appels, plus le brouillon d'annotation : de l'ordre de 20 à
40 $ selon les modèles. Le coût réel est relevé dans l'usage du Gateway, pas estimé. Les réglages
de seuils, eux, ne coûtent rien grâce aux réponses gardées.

## Ce qui en sort

- Le modèle par défaut et le repli, posés dans les secrets du projet distant.
- Les seuils réglés dans `packages/shared/src/scan-matching.ts`, avec les mesures en commentaire.
- Le coût par photo et par tranche de 100 livres.
- Les chiffres dans `docs/ROADMAP.md` : critère de la Phase 2 rempli, ou ce qui manque et pourquoi.
- Les erreurs restantes classées (dos illisible, livre hors catalogue, mauvaise édition, titre
  générique…), pour décider de la suite : prompt, recherche, ou écran de revue.

## Ordre

| Étape                                                       | Qui                        | Dépend de                                 |
| ----------------------------------------------------------- | -------------------------- | ----------------------------------------- |
| Outillage (réponses gardées, seuils, rapport, Cinemax, clé) | moi                        | fait                                      |
| Photos dans `eval/shelves/`                                 | toi                        | rien                                      |
| Clé AI Gateway                                              | toi                        | fait                                      |
| Brouillons d'annotation                                     | moi                        | photos                                    |
| Relecture des annotations                                   | toi                        | brouillons                                |
| Comparaison des modèles, réglage, vérification              | moi                        | annotations relues                        |
| Débit dans l'app                                            | moi, puis toi sur l'iPhone | modèle retenu ; TestFlight pour la caméra |
