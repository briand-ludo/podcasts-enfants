import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { allegerImages, dedoublonner, estAnnonce, grouper, lireFlux, normaliserTitre } from '../scripts/build-episodes.mjs'

const catalogue = JSON.parse(readFileSync(new URL('../podcasts.json', import.meta.url)))
const regle = (id) => catalogue.podcasts.find((p) => p.id === id).groupes
const ep = (titre, plus = {}) => ({ titre, date: '2024-12-01T00:00:00.000Z', saison: null, typeEpisode: 'full', ...plus })

test('podcasts.json : ids uniques, profils connus, regex valides', () => {
  const ids = catalogue.podcasts.map((p) => p.id)
  assert.equal(new Set(ids).size, ids.length)
  const connus = catalogue.profils.map((p) => p.id)
  for (const p of catalogue.podcasts) {
    assert.ok(p.profils.length && p.profils.every((x) => connus.includes(x)), p.id)
    if (p.groupes) assert.doesNotThrow(() => grouper([ep('Titre')], p.groupes), p.id)
  }
})

test('le dépôt public ne contient ni âge ni photo des enfants', () => {
  for (const p of catalogue.profils) assert.deepEqual(Object.keys(p).sort(), ['avatar', 'couleur', 'id', 'nom'])
})

test('titres : accents, ponctuation et petits mots ne comptent pas', () => {
  assert.equal(normaliserTitre('Pierrot, Poupouche et le consentement'), normaliserTitre('Pierrot et Poupouche et le Consentement !'))
})

test('annonces reconnues, vraies histoires gardées', () => {
  for (const t of ['[TRAILER] Saison 7', 'La Flamme de Noël – Bande-annonce', 'S11 ▪️ EP01 ▪️ SOS [EXTRAIT]', "Découvrez le programme d'avril !", 'Découvez le programme du mois de novembre'])
    assert.ok(estAnnonce(t), t)
  for (const t of ['Paco et la lettre surprise', 'Un message de Rodolphe ! #0', 'ÉPISODE TEASING - Paco et la drôle de soirée', 'Découvrez les aventures de Paco']) assert.ok(!estAnnonce(t), t)
})

test('Rodolphe et Gala : seule la saison du titre compte', () => {
  const e = [ep('S03 ▪ EP02 ▪ Avalé tout cru !', { saison: 1 }), ep('La grosse dispute [Hors-série]', { saison: 1 }), ep('Rodolphe vous répond #2'.normalize('NFD')), ep("C'est Noël ! [Hors-série]")]
  const g = grouper(e, regle('rodolphe-et-gala'))
  assert.deepEqual(e.map((x) => x.groupe), ['saison-3', 'autres', 'repondeur', 'noel'])
  assert.equal(e[0].numero, 2)
  assert.equal(g[0].titre, 'Saison 3')
})

test('Paco : numéro du titre, saison manquante, « lettre surprise » pas dans les bonus', () => {
  const e = [ep('ÉPISODE 1 - Paco et la lettre surprise', { saison: 2, date: '2023-12-01T00:00:00Z' }), ep('EPISODE 8 - Un secret', { date: '2025-11-10T00:00:00Z' }), ep('EPISODE 25 - Les kougelhopfs', { saison: 4, date: '2025-11-10T00:00:00Z' }), ep("Podcast du dimanche soir - L'entraide", { saison: 2 })]
  grouper(e, regle('contes-de-paco'))
  assert.deepEqual(e.map((x) => x.groupe), ['saison-2', 'saison-4', 'saison-4', 'dimanche'])
  assert.equal(e[1].numero, 8)
})

test('doublons : gardés dans le podcast le plus précis', () => {
  const cat = { podcasts: [{ id: 'grand' }, { id: 'precis', plusSpecifiqueQue: ['grand'] }] }
  const { episodes, retires } = dedoublonner(cat, new Map([['grand', [{ guid: 'a', titre: 'Le chien', podcastId: 'grand' }, { guid: 'b', titre: 'Autre', podcastId: 'grand' }]], ['precis', [{ guid: 'c', titre: 'Chien', podcastId: 'precis' }]]]))
  assert.equal(retires, 1)
  assert.deepEqual(episodes.map((e) => e.guid).sort(), ['b', 'c'])
})

test("images : version Apple seulement si c'est bien celle de l'épisode", () => {
  const e = [{ id: '1', guid: 'a', image: 'f/a' }, { id: '2', guid: 'b', image: 'f/b' }, { id: '3', guid: 'c', image: 'f/c' }, { id: '4', guid: 'd', image: 'f/d' }, { id: '5', guid: 'e' }]
  const apple = new Map([['a', 'p/a'], ['b', 'commune'], ['c', 'commune'], ['e', 'p/e']])
  allegerImages(e, apple, 'podcast', new Map([['4', 'https://is1-ssl.mzstatic.com/d']]))
  assert.deepEqual(e.map((x) => x.image), ['p/a', 'f/b', 'f/c', 'https://is1-ssl.mzstatic.com/d', undefined])
})

test('lecture d’un flux RSS', () => {
  const xml = `<rss xmlns:itunes="x"><channel><title>T</title><itunes:image href="c.jpg"/><itunes:type>serial</itunes:type>
    <item><title>Un</title><guid>g1</guid><pubDate>Mon, 02 Dec 2024 10:00:00 GMT</pubDate><itunes:duration>12:34</itunes:duration><itunes:image href="c.jpg"/><enclosure url="https://a/1.mp3" type="audio/mpeg" length="10"/></item>
    <item><title>Sans audio</title><guid>g2</guid></item></channel></rss>`
  const f = lireFlux(xml, { id: 'p' })
  assert.equal(f.episodes.length, 1)
  assert.equal(f.episodes[0].duree, 754)
  assert.equal(f.episodes[0].image, undefined)
  assert.equal(f.serie, true)
})
