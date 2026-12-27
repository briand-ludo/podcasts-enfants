#!/usr/bin/env node
// Génère public/episodes.json à partir de podcasts.json.
//
//   node scripts/build-episodes.mjs            → lit les flux et écrit public/episodes.json
//   node scripts/build-episodes.mjs --chercher → propose des ids Apple pour les podcasts qui n'en ont pas
//                                                (n'écrit rien : le parent vérifie puis met à jour podcasts.json)
//
// Pour chaque podcast : flux = feedUrl forcé dans podcasts.json, sinon feedUrl donné par
// l'API lookup d'Apple. Si un flux échoue, on garde les épisodes de la génération
// précédente pour ce podcast, pour qu'une panne d'un soir ne vide pas l'app.

import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { XMLParser } from 'fast-xml-parser'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CATALOGUE = resolve(ROOT, 'podcasts.json')
const SORTIE = resolve(ROOT, 'public/episodes.json')
const SORTIE_SUGGESTIONS = resolve(ROOT, 'public/suggestions.json')
// Sous-catégories d'« Enfants et famille » : Histoires pour enfants, Éducation pour enfants.
// (La catégorie entière mélange des podcasts pour les parents.)
const GENRES_SUGGESTIONS = [1520, 1519]
const MAX_EPISODES_PAR_PODCAST = 300
const UA = 'podcasts-enfants/1.0 (+usage familial)'

// ---------- utilitaires ----------

async function telecharger(url, { tentatives = 3, delaiMs = 20000 } = {}) {
  let derniereErreur
  for (let i = 1; i <= tentatives; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml, application/json, */*' },
        redirect: 'follow',
        signal: AbortSignal.timeout(delaiMs),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.text()
    } catch (e) {
      derniereErreur = e
      if (i < tentatives) await new Promise((r) => setTimeout(r, 1000 * i))
    }
  }
  throw new Error(`${url} : ${derniereErreur?.message ?? derniereErreur}`)
}

const texte = (v) => {
  if (v == null) return ''
  if (typeof v === 'object') return String(v['#text'] ?? '')
  return String(v)
}

const MOTS_VIDES = new Set(['et', 'le', 'la', 'les', 'l', 'de', 'du', 'des', 'd', 'un', 'une', 'a', 'au', 'aux'])

/**
 * Titre normalisé pour comparer deux épisodes : minuscules, sans accents, sans ponctuation
 * ni petits mots (« Pierrot, Poupouche et le consentement » = « Pierrot et Poupouche et le consentement »).
 */
export function normaliserTitre(t) {
  return texte(t)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’'`"«»“”]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((m) => m && !MOTS_VIDES.has(m))
    .join(' ')
}

/** "1:02:03", "12:34", "754" → secondes. */
function dureeEnSecondes(v) {
  const s = texte(v).trim()
  if (!s) return null
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s))
  const parts = s.split(':').map(Number)
  if (parts.some(Number.isNaN)) return null
  return parts.reduce((acc, n) => acc * 60 + n, 0)
}

const idCourt = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12)

const premier = (v) => (Array.isArray(v) ? v[0] : v)

// ---------- Apple ----------

async function lookupApple(ids) {
  const res = new Map()
  for (let i = 0; i < ids.length; i += 50) {
    const lot = ids.slice(i, i + 50)
    const json = JSON.parse(await telecharger(`https://itunes.apple.com/lookup?id=${lot.join(',')}&country=FR&entity=podcast`))
    for (const r of json.results ?? []) res.set(r.collectionId, r)
  }
  return res
}

async function chercherIds(catalogue) {
  const manquants = catalogue.podcasts.filter((p) => !p.appleId)
  if (!manquants.length) return console.log('Tous les podcasts ont un id Apple.')
  for (const p of manquants) {
    const q = new URLSearchParams({ term: p.titre, media: 'podcast', country: 'FR', limit: '5' })
    const json = JSON.parse(await telecharger(`https://itunes.apple.com/search?${q}`))
    console.log(`\n${p.titre} (${p.producteur})`)
    if (!json.results?.length) console.log('  aucun résultat')
    for (const r of json.results ?? [])
      console.log(`  ${r.collectionId}  ${r.collectionName} — ${r.artistName} (${r.trackCount} ép.)  ${r.feedUrl ?? 'sans flux'}`)
  }
  console.log('\nVérifie les candidats, puis renseigne appleId dans podcasts.json.')
}

async function suggestions(catalogue) {
  const dejaLa = new Set(catalogue.podcasts.map((p) => String(p.appleId)))
  const vus = new Set()
  const liste = []
  for (const genre of GENRES_SUGGESTIONS) {
    const json = JSON.parse(await telecharger(`https://itunes.apple.com/fr/rss/toppodcasts/limit=50/genre=${genre}/json`))
    for (const e of json.feed?.entry ?? []) {
      const appleId = e.id?.attributes?.['im:id']
      if (!appleId || dejaLa.has(appleId) || vus.has(appleId)) continue
      vus.add(appleId)
      liste.push({
        appleId: Number(appleId),
        titre: e['im:name']?.label ?? '',
        producteur: e['im:artist']?.label ?? '',
        image: e['im:image']?.at(-1)?.label?.replace(/\/\d+x\d+bb/, '/300x300bb') ?? null,
        resume: (e.summary?.label ?? '').slice(0, 2000),
      })
    }
  }
  return liste
}

/**
 * Remplace les images d'épisodes des flux (parfois 3000 px, 1,8 Mo) par la version 600 px d'Apple.
 * `apple` : Map guid → artworkUrl600. `precedentes` : Map id → image déjà en ligne (Apple ne donne que
 * les 200 derniers épisodes : on garde ce qu'on avait trouvé avant).
 * Quand Apple n'a pas l'image de l'épisode, il renvoie celle du podcast : on garde alors l'image d'origine.
 */
export function allegerImages(episodes, apple, imagePodcast, precedentes = new Map()) {
  const origines = new Map() // image Apple → images d'origine qu'elle prétend remplacer
  for (const e of episodes) {
    const u = apple.get(e.guid)
    if (u && e.image) origines.set(u, (origines.get(u) ?? new Set()).add(e.image))
  }
  for (const e of episodes) {
    if (!e.image) continue
    const u = apple.get(e.guid)
    if (u && u !== imagePodcast && origines.get(u).size === 1) e.image = u
    else if (!u && precedentes.get(e.id)?.includes('.mzstatic.com/')) e.image = precedentes.get(e.id)
  }
}

/** Même image, trois fois plus légère. */
const enWebp = (u) => u?.replace(/(\/600x600bb)\.jpg$/, '$1.webp') ?? null

async function imagesApple(appleId) {
  const json = JSON.parse(await telecharger(`https://itunes.apple.com/lookup?id=${appleId}&country=FR&entity=podcastEpisode&limit=200`))
  return new Map((json.results ?? []).filter((r) => r.episodeGuid && r.artworkUrl600).map((r) => [r.episodeGuid, enWebp(r.artworkUrl600)]))
}

// ---------- RSS ----------

/** Bandes-annonces, extraits, « programme du mois »… : masqués dans l'app sauf choix contraire dans Gérer. */
const ANNONCE = /bande[- ]annonce|\btrailer\b|\bteaser\b|\[extrait\]|^d[ée]cou?v\S* le programme|futur du podcast/i
export const estAnnonce = (titre) => ANNONCE.test(titre.normalize('NFC'))

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  isArray: (nom) => nom === 'item',
  processEntities: true,
  htmlEntities: true,
})

export function lireFlux(xml, podcast) {
  const doc = parser.parse(xml)
  const channel = doc?.rss?.channel
  if (!channel) throw new Error("ce n'est pas un flux RSS")
  const imageFlux = premier(channel['itunes:image'])?.['@href'] ?? texte(channel.image?.url) ?? null

  const episodes = []
  for (const item of channel.item ?? []) {
    const enclosure = premier(item.enclosure)
    const audio = enclosure?.['@url']
    if (!audio) continue
    const guid = texte(item.guid) || audio
    const date = new Date(texte(item.pubDate))
    const image = premier(item['itunes:image'])?.['@href']
    const saison = Number(texte(premier(item['itunes:season']))) || null
    const typeEpisode = texte(premier(item['itunes:episodeType'])).trim().toLowerCase() || 'full'
    episodes.push({
      saison,
      typeEpisode,
      id: idCourt(guid),
      guid,
      podcastId: podcast.id,
      titre: texte(item.title).trim(),
      date: Number.isNaN(date.getTime()) ? null : date.toISOString(),
      duree: dureeEnSecondes(item['itunes:duration']),
      audio,
      type: enclosure['@type'] || 'audio/mpeg',
      taille: Number(enclosure['@length']) || null,
      ...(image && image !== imageFlux ? { image } : {}),
      ...(estAnnonce(texte(item.title)) ? { annonce: true } : {}),
    })
  }
  episodes.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
  const groupes = podcast.groupes ? grouper(episodes, podcast.groupes) : null
  for (const e of episodes) {
    delete e.saison
    delete e.typeEpisode
  }
  // « serial » = série à écouter dans l'ordre (épisode 1, 2, 3…)
  const serie = texte(premier(channel['itunes:type'])).trim().toLowerCase() === 'serial'
  return { titreFlux: texte(channel.title).trim(), image: imageFlux, serie, groupes, episodes: episodes.slice(0, MAX_EPISODES_PAR_PODCAST) }
}

// ---------- groupes d'épisodes ----------

/** « ÉPISODE 12 - … », « Episode 3 — … » → 12, 3 (le numéro du titre, plus fiable que celui du flux). */
const numeroDuTitre = (titre) => Number(/^\s*[ée]pisode\s*(\d+)/i.exec(titre)?.[1]) || null

/**
 * Range chaque épisode dans un groupe, selon la règle `groupes` du podcast dans podcasts.json :
 *  - `themes` : [{ id, titre, emoji, motif (regex sur le titre), types (itunes:episodeType) }], testés dans l'ordre ;
 *  - `saisons` : libellé des saisons (itunes:season), « {annee} » et « {n} » sont remplacés.
 *    `motifSaison` / `motifNumero` : regex sur le titre (1er groupe = le nombre) ; avec `motifSaison`, itunes:season est ignoré.
 *    Un épisode sans saison prend celle de l'épisode daté le plus proche,
 *    sauf avec `saisonManquante: "autres"` : il va alors dans le groupe « autres » (libellé `autres`).
 * Ajoute à chaque épisode `groupe` (id) et `numero` (ordre de lecture dans le groupe).
 */
export function grouper(episodes, regle) {
  const extraire = (motif, titre) => (motif ? Number(new RegExp(motif, 'i').exec(titre)?.[1]) || null : null)
  // Avec un motif, seule la saison du titre (« S03 ▪ EP02 ») compte : itunes:season est souvent faux
  // (Rodolphe et Gala marque « saison 1 » ses hors-séries).
  if (regle.motifSaison) for (const e of episodes) e.saison = extraire(regle.motifSaison, e.titre.normalize('NFC'))
  const avecSaison = episodes.filter((e) => e.saison)
  const temps = (e) => (e.date ? Date.parse(e.date) : 0)
  const groupes = new Map()
  const ajouterGroupe = (id, titre, emoji) => groupes.get(id) ?? groupes.set(id, { id, titre, emoji, annees: [] }).get(id)

  for (const e of episodes) {
    e.numero = extraire(regle.motifNumero, e.titre) ?? numeroDuTitre(e.titre)
    // NFC : un « é » peut arriver décomposé (e + accent) et ne plus correspondre au motif
    const titreNfc = e.titre.normalize('NFC')
    const theme = (regle.themes ?? []).find((t) => (t.motif && new RegExp(t.motif.normalize('NFC'), 'i').test(titreNfc)) || t.types?.includes(e.typeEpisode))
    if (theme) {
      ajouterGroupe(theme.id, theme.titre, theme.emoji ?? null)
      e.groupe = theme.id
      continue
    }
    if (regle.saisons) {
      let saison = e.saison
      if (!saison && avecSaison.length && regle.saisonManquante !== 'autres') saison = avecSaison.reduce((m, x) => (Math.abs(temps(x) - temps(e)) < Math.abs(temps(m) - temps(e)) ? x : m)).saison
      if (saison) {
        const g = ajouterGroupe(`saison-${saison}`, null, regle.emojiSaisons ?? null)
        g.saison = saison
        if (e.date) g.annees.push(e.date.slice(0, 4))
        e.groupe = g.id
        continue
      }
    }
    ajouterGroupe('autres', regle.autres ?? 'Autres épisodes', regle.emojiAutres ?? null)
    e.groupe = 'autres'
  }

  const liste = [...groupes.values()]
  for (const g of liste) {
    if (g.saison) {
      // l'année la plus fréquente de la saison (une date aberrante ne change pas le libellé)
      const compte = {}
      for (const a of g.annees) compte[a] = (compte[a] ?? 0) + 1
      const annee = Object.entries(compte).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
      g.titre = regle.saisons.replace('{annee}', annee).replace('{n}', g.saison)
    }
  }
  // Saisons de la plus récente à la plus ancienne, puis les thèmes dans l'ordre de la règle, puis « autres ».
  const rang = (g) => (g.saison ? -g.saison : g.id === 'autres' ? 1e6 : 1e3 + (regle.themes ?? []).findIndex((t) => t.id === g.id))
  return liste.sort((a, b) => rang(a) - rang(b)).map(({ id, titre, emoji }) => ({ id, titre, emoji }))
}

// ---------- dédoublonnage ----------

/**
 * Un épisode présent dans deux flux n'apparaît qu'une fois.
 * - même guid : doublon, quels que soient les podcasts ;
 * - même titre normalisé : doublon seulement entre podcasts liés par `plusSpecifiqueQue`
 *   (deux podcasts sans lien peuvent raconter chacun « Le Petit Chaperon rouge »).
 * L'épisode est gardé dans le podcast le plus spécifique.
 */
export function dedoublonner(catalogue, episodesParPodcast) {
  const liens = new Map() // podcastId → Set des podcasts qu'il « domine »
  for (const p of catalogue.podcasts) liens.set(p.id, new Set(p.plusSpecifiqueQue ?? []))

  // Les plus spécifiques d'abord : ils réservent leurs épisodes.
  const ordre = [...catalogue.podcasts].sort((a, b) => {
    if (liens.get(a.id).has(b.id)) return -1
    if (liens.get(b.id).has(a.id)) return 1
    return 0
  })

  const parGuid = new Map()
  const parTitre = new Map() // titre normalisé → podcastId
  const garde = []
  let retires = 0
  for (const p of ordre) {
    for (const ep of episodesParPodcast.get(p.id) ?? []) {
      const titre = normaliserTitre(ep.titre)
      const proprio = parTitre.get(titre)
      const doublonTitre = proprio && proprio !== p.id && liens.get(proprio)?.has(p.id)
      if (parGuid.has(ep.guid) || doublonTitre) {
        retires++
        continue
      }
      parGuid.set(ep.guid, p.id)
      if (titre && !parTitre.has(titre)) parTitre.set(titre, p.id)
      garde.push(ep)
    }
  }
  return { episodes: garde, retires }
}

// ---------- principal ----------

async function main() {
  const catalogue = JSON.parse(await readFile(CATALOGUE, 'utf8'))
  if (process.argv.includes('--chercher')) return chercherIds(catalogue)

  let precedent = null
  try {
    precedent = JSON.parse(await readFile(SORTIE, 'utf8'))
  } catch {
    /* première génération */
  }

  const ids = catalogue.podcasts.map((p) => p.appleId).filter(Boolean)
  let apple = new Map()
  try {
    apple = await lookupApple(ids)
  } catch (e) {
    console.warn(`⚠️  API Apple injoignable (${e.message}) : seuls les feedUrl forcés seront lus.`)
  }

  const imagesEnLigne = new Map((precedent?.episodes ?? []).filter((e) => e.image).map((e) => [e.id, e.image]))
  const episodesParPodcast = new Map()
  const etat = []
  await Promise.all(
    catalogue.podcasts.map(async (p) => {
      const infoApple = p.appleId ? apple.get(p.appleId) : null
      const feedUrl = p.feedUrl || infoApple?.feedUrl || null
      const base = {
        id: p.id,
        titre: p.titre,
        appleId: p.appleId,
        profils: p.profils,
        image: enWebp(infoApple?.artworkUrl600),
        feedUrl,
      }
      if (!feedUrl) {
        const raison = !p.appleId ? "pas d'id Apple" : !infoApple ? 'id inconnu chez Apple' : 'Apple ne fournit pas de flux'
        etat.push({ ...base, statut: 'sans-flux', message: raison, nbEpisodes: 0 })
        return
      }
      try {
        const flux = lireFlux(await telecharger(feedUrl), p)
        if (p.feedUrl) console.log(`Flux forcé pour « ${p.titre} » → « ${flux.titreFlux} »`)
        if (p.appleId)
          await imagesApple(p.appleId)
            .catch((e) => (console.warn(`⚠️  Images Apple de ${p.titre} : ${e.message}`), new Map()))
            .then((m) => allegerImages(flux.episodes, m, base.image, imagesEnLigne))
        episodesParPodcast.set(p.id, flux.episodes)
        etat.push({ ...base, image: base.image ?? flux.image, serie: flux.serie, groupes: flux.groupes, statut: 'ok', nbEpisodes: flux.episodes.length })
      } catch (e) {
        const anciens = precedent?.episodes?.filter((ep) => ep.podcastId === p.id) ?? []
        const ancienEtat = precedent?.podcasts?.find((x) => x.id === p.id)
        episodesParPodcast.set(p.id, anciens.map((ep) => ({ ...ep, guid: ep.guid ?? ep.id })))
        etat.push({ ...base, image: base.image ?? ancienEtat?.image ?? null, serie: ancienEtat?.serie ?? false, groupes: ancienEtat?.groupes ?? null, statut: 'erreur', message: e.message, nbEpisodes: anciens.length })
      }
    }),
  )

  const { episodes, retires } = dedoublonner(catalogue, episodesParPodcast)
  episodes.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))

  // Recompte après dédoublonnage, dans l'ordre du catalogue.
  const compte = new Map()
  for (const ep of episodes) compte.set(ep.podcastId, (compte.get(ep.podcastId) ?? 0) + 1)
  const podcasts = catalogue.podcasts.map((p) => {
    const e = etat.find((x) => x.id === p.id)
    if (!e.groupes) delete e.groupes
    else {
      // image et nombre d'épisodes de chaque groupe, après dédoublonnage ; les groupes vides disparaissent
      const eps = episodes.filter((x) => x.podcastId === p.id)
      e.groupes = e.groupes
        .map((g) => {
          const dans = eps.filter((x) => x.groupe === g.id).sort((a, b) => (a.numero ?? 0) - (b.numero ?? 0) || (a.date ?? '').localeCompare(b.date ?? ''))
          return { ...g, nb: dans.length, image: dans.find((x) => x.image)?.image ?? null }
        })
        .filter((g) => g.nb > 0)
    }
    return { ...e, nbEpisodes: compte.get(p.id) ?? 0 }
  })

  const sortie = {
    genereLe: new Date().toISOString(),
    depot: process.env.GITHUB_REPOSITORY ?? null,
    profils: catalogue.profils,
    podcasts,
    episodes,
  }
  await mkdir(dirname(SORTIE), { recursive: true })
  await writeFile(SORTIE, JSON.stringify(sortie))

  try {
    const liste = await suggestions(catalogue)
    await writeFile(SORTIE_SUGGESTIONS, JSON.stringify({ genereLe: sortie.genereLe, suggestions: liste }))
    console.log(`${liste.length} suggestions « Enfants et famille »`)
  } catch (e) {
    console.warn(`⚠️  Suggestions non mises à jour : ${e.message}`)
  }

  // Résumé lisible dans les logs de l'Action
  console.log(`\n${episodes.length} épisodes, ${retires} doublons retirés\n`)
  for (const p of podcasts) {
    const icone = { ok: '✅', erreur: '❌', 'sans-flux': '⚪' }[p.statut]
    console.log(`${icone} ${p.titre.padEnd(42)} ${String(p.nbEpisodes).padStart(4)} ép.${p.message ? '  — ' + p.message : ''}`)
  }

  if (!podcasts.some((p) => p.statut === 'ok')) {
    console.error('\nAucun flux lu : échec.')
    process.exit(1)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
