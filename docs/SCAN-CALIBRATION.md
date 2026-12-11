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

Les annotations listent des livres de ta maison : on les garde hors de git, sauf si tu préfères les
publier (le dépôt est public).

## Ce que je construis avant (sans clé, dès maintenant)

L'outil `pnpm eval:scan` existe, mais il rappelle le modèle à chaque essai. Régler des seuils
demanderait des dizaines de passages payants sur les mêmes photos. Donc :

1. **Garder les réponses du modèle** : `--save-vision <dossier>` enregistre la réponse de chaque
   tuile (par photo, modèle et version du prompt) ; `--from-vision <dossier>` les relit au lieu
   d'appeler le modèle. Un réglage de seuils ne coûte alors plus rien.
2. **Choisir le modèle en ligne de commande** (`--model`), pour comparer plusieurs modèles sur les
   mêmes photos.
3. **Seuils réglables** : le rapprochement prend ses seuils en paramètre (les valeurs actuelles
   restent celles par défaut), et `--sweep` essaie une grille de valeurs sur les réponses gardées.
   Il retient le réglage qui maximise le rappel tant que la précision reste ≥ 95 %.
4. **Rapprocher avec le vrai catalogue** : l'évaluation interroge Cinemax (2,4 millions d'œuvres),
   pas le Meilisearch local (500 000), sinon le rappel mesuré serait faussement bas.
5. **Le brouillon d'annotation** (`--draft-annotations`) : une liste par photo, à relire.
6. **Lire la clé où elle est** : l'outil prend `VISION_API_KEY`, ou à défaut `GATEWAY_API_KEY` du
   `.env.local` de la racine, sans jamais l'écrire dans un rapport ou une sortie.
7. **Un rapport lisible** : rappel et précision par photo et au total, à part pour les livres du
   catalogue et pour les autres, les erreurs une par une (« trouvé » à tort, oubliés), jetons et
   temps par photo.

Tout cela est testé avec les réponses simulées, sans appel payant.

## Les mesures (avec la clé et les photos)

1. **Tirage au sort** : deux tiers des photos servent au réglage, un tiers est mis de côté pour
   vérifier à la fin. Sans ce tiers, on règle les seuils sur les mêmes photos qu'on mesure, et les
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
| Outillage (réponses gardées, seuils, rapport, Cinemax, clé) | moi                        | rien, dès maintenant                      |
| Photos dans `eval/shelves/`                                 | toi                        | rien                                      |
| Clé AI Gateway                                              | toi                        | fait                                      |
| Brouillons d'annotation                                     | moi                        | photos                                    |
| Relecture des annotations                                   | toi                        | brouillons                                |
| Comparaison des modèles, réglage, vérification              | moi                        | annotations relues                        |
| Débit dans l'app                                            | moi, puis toi sur l'iPhone | modèle retenu ; TestFlight pour la caméra |
