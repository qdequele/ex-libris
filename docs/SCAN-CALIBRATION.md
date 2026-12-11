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

Vérifié : tests sur les réponses simulées, parcours complet sur une photo de synthèse (sauvegarde,
relecture, réglage, brouillon) et un vrai appel à `anthropic/claude-haiku-5-5` via le Gateway,
rapproché sur Cinemax.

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
3. **Réglage des seuils** sur les réponses gardées des deux ou trois meilleurs modèles.
4. **Vérification** sur le tiers mis de côté, une seule fois, avec le modèle et les seuils retenus.
   Si les cibles ne tiennent pas, on regarde les erreurs avant de toucher à quoi que ce soit
   (prompt, découpage en tuiles, recherche dans le catalogue).
5. **Débit dans l'app** : la clé posée sur le projet distant (`VISION_API_KEY`,
   `VISION_PROVIDER=openai-compatible`), un import de 150 livres chronométré depuis le simulateur
   (photothèque) puis, avec TestFlight, depuis ton iPhone avec la caméra.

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
