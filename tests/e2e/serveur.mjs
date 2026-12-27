// Sert dist/ avec un petit catalogue inventé, et un faux hébergeur audio dont on provoque les pannes.
import { test as base } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const DIST = path.resolve(import.meta.dirname, '../../dist')
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' }

// 20 s de silence
const N = 8000 * 20
const WAV = Buffer.alloc(44 + N, 128)
WAV.write('RIFF', 0); WAV.writeUInt32LE(36 + N, 4); WAV.write('WAVEfmt ', 8); WAV.writeUInt32LE(16, 16)
WAV.writeUInt16LE(1, 20); WAV.writeUInt16LE(1, 22); WAV.writeUInt32LE(8000, 24); WAV.writeUInt32LE(8000, 28)
WAV.writeUInt16LE(1, 32); WAV.writeUInt16LE(8, 34); WAV.write('data', 36); WAV.writeUInt32LE(N, 40)

function catalogue(hoteAudio) {
  const podcast = (id, titre, plus) => ({ id, titre, appleId: 1, profils: ['petit', 'grand'], image: null, feedUrl: 'x', statut: 'ok', nbEpisodes: 12, serie: false, ...plus })
  const episodes = (podcastId, titre, n, plus = () => ({})) =>
    Array.from({ length: n }, (_, i) => ({
      id: `${podcastId}-${i + 1}`, podcastId, titre: `${titre} ${i + 1}`, date: new Date(Date.now() - (i + 1) * 86_400_000).toISOString(),
      duree: 20, audio: `${hoteAudio}/${podcastId}-${i + 1}.wav`, type: 'audio/wav', taille: WAV.length, ...plus(i),
    }))
  return {
    genereLe: new Date().toISOString(), depot: 'x/y',
    profils: [{ id: 'petit', nom: 'Petit', avatar: '🐻', couleur: '#4FB3BF' }, { id: 'grand', nom: 'Grand', avatar: '🦊', couleur: '#FF8A3D' }],
    podcasts: [
      podcast('contes', 'Contes'),
      podcast('saisons', 'Saisons', { groupes: [{ id: 's2', titre: 'Saison 2', emoji: '🚀', nb: 3, image: null }, { id: 's1', titre: 'Saison 1', emoji: '🚀', nb: 3, image: null }, { id: 'pub', titre: 'Annonces', emoji: '🎁', nb: 1, image: null }] }),
    ],
    episodes: [
      ...episodes('contes', 'Conte', 12, (i) => (i === 1 ? { titre: 'Bande-annonce', annonce: true } : {})),
      ...episodes('saisons', 'Voyage', 7, (i) => (i === 6 ? { groupe: 'pub', annonce: true } : { groupe: i < 3 ? 's2' : 's1', numero: (i % 3) + 1 })),
    ].sort((a, b) => b.date.localeCompare(a.date)),
  }
}

const ecouter = (gestion) => new Promise((ok) => { const s = http.createServer(gestion).listen(0, () => ok(s)) })

export const test = base.extend({
  site: async ({}, use) => {
    const audio = { mode: 'ok', cors: true, demandes: [] }
    const hebergeur = await ecouter((q, r) => {
      audio.demandes.push(q.url)
      const H = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', ...(audio.cors ? { 'access-control-allow-origin': '*' } : {}) }
      if (audio.mode === 'panne') return q.socket.destroy()
      if (audio.mode === 'coupe-au-milieu') {
        r.writeHead(200, { ...H, 'content-length': WAV.length })
        r.write(WAV.subarray(0, 5000))
        return setTimeout(() => q.socket.destroy(), 100)
      }
      const repondre = () => {
        const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range ?? '')
        if (!m) return r.writeHead(200, { ...H, 'content-length': WAV.length }), r.end(WAV)
        const [a, b] = [Number(m[1]), m[2] ? Number(m[2]) : WAV.length - 1]
        r.writeHead(206, { ...H, 'content-range': `bytes ${a}-${b}/${WAV.length}`, 'content-length': b - a + 1 })
        r.end(WAV.subarray(a, b + 1))
      }
      if (audio.mode === 'lent') setTimeout(repondre, 500)
      else repondre()
    })
    const donnees = JSON.stringify(catalogue(`http://127.0.0.1:${hebergeur.address().port}`))
    // Le site est construit pour /<dépôt>/ sur GitHub : on lit ce préfixe dans la page.
    const prefixe = /src="([^"]*)assets\//.exec(readFileSync(path.join(DIST, 'index.html'), 'utf8'))[1]
    const web = await ecouter(async (q, r) => {
      const u = q.url.split('?')[0].replace(prefixe, '') || 'index.html'
      if (u === 'episodes.json') return r.writeHead(200, { 'content-type': TYPES['.json'] }), r.end(donnees)
      if (u === 'suggestions.json') return r.writeHead(404).end()
      try {
        const contenu = await readFile(path.join(DIST, u))
        r.writeHead(200, { 'content-type': TYPES[path.extname(u)] ?? 'text/plain' })
        r.end(contenu)
      } catch {
        r.writeHead(404).end()
      }
    })
    await use({ url: `http://localhost:${web.address().port}${prefixe}`, audio })
    for (const s of [hebergeur, web]) {
      s.closeAllConnections()
      s.close()
    }
  },
  /** Page ouverte sur le choix du profil. `window.__audio` = l'élément audio de l'app. */
  app: async ({ page, site }, use) => {
    const erreurs = []
    page.on('pageerror', (e) => erreurs.push(e.message))
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function () {
        window.__audio = this
        return play.call(this)
      }
    })
    await page.goto(site.url)
    await page.locator('.tuile-profil').first().waitFor()
    await use(page)
    if (erreurs.length) throw new Error(`Erreurs dans la page : ${erreurs.join(' ; ')}`)
  },
})
export { expect } from '@playwright/test'
