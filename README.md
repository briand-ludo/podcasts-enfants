# Podcasts enfants

Petite app familiale (PWA) pour que deux enfants qui ne lisent pas encore écoutent leurs podcasts sur l'iPhone.
Usage strictement privé : pas de compte, pas de statistiques, rien n'est collecté.

## Comment ça marche

1. `podcasts.json` liste les podcasts et à qui ils sont montrés.
2. Deux fois par jour, et à chaque modification, GitHub Actions lance `scripts/build-episodes.mjs` : il lit les flux RSS et écrit `public/episodes.json` (titres, dates, liens). Aucun fichier audio n'est copié.
3. L'app est publiée sur GitHub Pages. L'iPhone lit l'audio directement chez l'hébergeur de chaque podcast.

Prénoms, photos, positions et téléchargements restent sur l'iPhone (sauvegarde possible dans Gérer).

## Ajouter ou corriger un podcast

- Depuis l'app : Gérer → Ajouter un podcast.
- À la main : une entrée dans `podcasts.json`. `appleId` suffit en général ; sinon, renseigner `feedUrl` (adresse du flux RSS).
- `groupes` (facultatif) range les épisodes par onglets : voir `contes-de-paco` et `rodolphe-et-gala`.

## Développement

```sh
npm ci
npm run episodes   # génère public/episodes.json
npm run dev
npm test           # script de génération
npm run build && npm run test:e2e   # l'app, dans un navigateur
```
