import express from 'express';
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { existsSync, mkdirSync, writeFileSync, readFileSync, unlinkSync } from 'fs';
import { execFile } from 'child_process';
import { tmpdir } from 'os';
import { crawlSite } from '/opt/shared/cf-crawler.mjs';
import { extractVslFromUrl } from '/opt/shared/vsl-extractor.mjs';
import { fetchGoogleTrends, fetchNews, analyzeMarketPulse } from '/opt/shared/market-pulse.mjs';
import multer from 'multer';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PORT = 3013;
const OPENROUTER_KEY = process.env.OPENROUTER_KEY || 'your_openrouter_key_here';
const DATA_DIR = '/opt/offer-decoder/data';
const UPLOADS_DIR = '/opt/offer-decoder/uploads';
if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
if (!existsSync(UPLOADS_DIR)) mkdirSync(UPLOADS_DIR, { recursive: true });

// ── DB ──────────────────────────────────────────────────────────────────────
const db = new Database(join(DATA_DIR, 'offers.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS offers (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    domain TEXT,
    mode TEXT DEFAULT 'affiliation',
    status TEXT DEFAULT 'pending',
    pages_crawled INTEGER DEFAULT 0,
    raw_content TEXT,
    analysis TEXT,
    vsl_analysis TEXT,
    vsl_platform TEXT,
    vsl_transcript TEXT,
    enrichments TEXT DEFAULT '[]',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    completed_at DATETIME,
    error TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_offers_created ON offers(created_at DESC);
`);

// Migrations
const _migCols = ['vsl_platform TEXT', 'vsl_transcript TEXT'];
for (const _col of _migCols) {
  try { db.exec('ALTER TABLE offers ADD COLUMN ' + _col); } catch(e) {}
}

// ── File upload ──────────────────────────────────────────────────────────────
const upload = multer({ dest: UPLOADS_DIR, limits: { fileSize: 20 * 1024 * 1024 } });

// ── In-memory jobs ──────────────────────────────────────────────────────────
const jobs = new Map();

// ── Claude call ─────────────────────────────────────────────────────────────
async function callClaude(system, user, maxTokens = 8000) {
  const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${OPENROUTER_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'anthropic/claude-sonnet-4-5',
      max_tokens: maxTokens,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(JSON.stringify(data));
  return data.choices[0].message.content.trim();
}

function parseJSON(raw) {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Pas de JSON');
  let s = m[0].replace(/"((?:[^"\\]|\\.)*)"/g, (match, inner) =>
    '"' + inner.replace(/\r\n/g,'\\n').replace(/\n/g,'\\n').replace(/\r/g,'\\n').replace(/\t/g,'\\t') + '"'
  );
  try { return JSON.parse(s); } catch(e) {
    const op = (s.match(/\{/g)||[]).length - (s.match(/\}/g)||[]).length;
    const oa = (s.match(/\[/g)||[]).length - (s.match(/\]/g)||[]).length;
    let f = s;
    for (let i=0;i<oa;i++) f+=']';
    for (let i=0;i<op;i++) f+='}';
    return JSON.parse(f);
  }
}

// ── VSL Analysis ─────────────────────────────────────────────────────────────
async function analyzeVsl(transcript, platform, url) {
  const system = `Tu es un expert en copywriting et psychologie de la persuasion. Tu déconstruis des VSL (Video Sales Letters) pour en comprendre POURQUOI elles fonctionnent.
Tu es exhaustif, précis, tu cites des extraits exacts. Tu réponds UNIQUEMENT en JSON valide.`;

  const user = `Analyse complète et déconstruction de cette VSL (${platform}).
URL: ${url}

TRANSCRIPT COMPLET:
${transcript.slice(0, 20000)}

---

Génère UNIQUEMENT ce JSON :
{
  "resume_30s": "Résumé de la VSL en 30 secondes — de quoi ça parle, à qui, et quelle promesse",
  "duree_estimee": "Durée estimée en minutes basée sur le transcript",
  "structure_timeline": [
    { "phase": "Hook", "duree": "0-30s", "contenu": "Ce qui se passe", "technique": "Technique utilisée", "pourquoi": "Pourquoi ça accroche" },
    { "phase": "Problème", "duree": "30s-2min", "contenu": "Ce qui se passe", "technique": "Technique utilisée", "pourquoi": "Pourquoi ça marche" },
    { "phase": "Agitation", "duree": "2-4min", "contenu": "Ce qui se passe", "technique": "Technique utilisée", "pourquoi": "Pourquoi ça marche" },
    { "phase": "Solution", "duree": "4-7min", "contenu": "Ce qui se passe", "technique": "Technique utilisée", "pourquoi": "Pourquoi ça marche" },
    { "phase": "Preuve", "duree": "7-10min", "contenu": "Ce qui se passe", "technique": "Technique utilisée", "pourquoi": "Pourquoi ça marche" },
    { "phase": "Offre & CTA", "duree": "10min+", "contenu": "Ce qui se passe", "technique": "Technique utilisée", "pourquoi": "Pourquoi ça marche" }
  ],
  "hook_analyse": {
    "texte_exact": "Citation exacte des 30 premières secondes",
    "technique": "Nom de la technique (curiosity gap, bold claim, question, identification...)",
    "biais_cognitif": "Biais utilisé",
    "pourquoi_ca_accroche": "Explication psychologique précise"
  },
  "frameworks_identifies": [
    { "framework": "Nom (ex: PAS, AIDA, Story Selling, Fear-Based, Big Idea...)", "description": "Comment il est utilisé dans cette VSL" }
  ],
  "storytelling": {
    "type_histoire": "Transformation personnelle / Découverte / Héros et mentor / Antagoniste commun / etc.",
    "personnages": ["Narrateur/vendeur", "Le client type (avatar)", "Antagoniste (si présent)"],
    "arc_narratif": "Résumé de l'arc : situation initiale → problème → élément déclencheur → solution → transformation",
    "techniques_emotionnelles": ["Technique 1", "Technique 2", "Technique 3"]
  },
  "phrases_qui_font_mouche": [
    { "phrase": "Citation exacte", "timing_estime": "~3min", "pourquoi": "Pourquoi cette phrase est puissante", "biais": "Biais cognitif activé" },
    { "phrase": "Citation exacte 2", "timing_estime": "~5min", "pourquoi": "Explication", "biais": "Biais" },
    { "phrase": "Citation exacte 3", "timing_estime": "~7min", "pourquoi": "Explication", "biais": "Biais" },
    { "phrase": "Citation exacte 4", "timing_estime": "~8min", "pourquoi": "Explication", "biais": "Biais" },
    { "phrase": "Citation exacte 5", "timing_estime": "~10min", "pourquoi": "Explication", "biais": "Biais" }
  ],
  "psychologie": {
    "biais_principaux": ["Biais 1 — comment utilisé", "Biais 2 — comment utilisé", "Biais 3 — comment utilisé"],
    "triggers_emotionnels": ["Peur de...", "Désir de...", "Identité..."],
    "montee_en_pression": "Comment la pression monte progressivement vers le CTA",
    "gestion_objections": ["Objection 1 → comment traitée", "Objection 2 → comment traitée"]
  },
  "ctas": [
    { "moment": "Premier CTA", "timing": "~X min", "formulation": "Citation exacte ou proche", "technique_urgence": "Technique utilisée" }
  ],
  "composition_argumentaire": "Explication de la séquence logique des arguments — pourquoi ils sont dans cet ordre précis",
  "ce_qui_fait_que_ca_marche": "Synthèse en 5-8 phrases : les 3-5 éléments clés qui font le succès de cette VSL",
  "points_ameliorables": ["Ce qui pourrait être amélioré 1", "Ce qui pourrait être amélioré 2"],
  "score_vsl": { "note": 8.5, "verdict": "Phrase de verdict sur la qualité de la VSL" }
}

CONTRAINTES : JSON valide, phrases_qui_font_mouche minimum 5, citations exactes du transcript, structure_timeline = toutes les phases présentes (adapter si manquantes).`;

  const raw = await callClaude(system, user, 10000);
  return parseJSON(raw);
}

// ── Main Analysis Prompts ─────────────────────────────────────────────────────
function buildAffiliationPrompt(url, pagesCrawled, rawContent, vslTranscript, vslPlatform) {
  return `Analyse cette offre affiliée et donne une intelligence complète pour la promouvoir.

URL: ${url}

CONTENU LP (${pagesCrawled} pages):
${rawContent.slice(0, vslTranscript ? 9000 : 16000)}${vslTranscript ? `

---
## TRANSCRIPT VSL (${vslPlatform})
${vslTranscript.slice(0, 9000)}` : ''}

---

Génère UNIQUEMENT ce JSON :
{
  "snapshot": {
    "nom_offre": "Nom",
    "headline_principal": "Headline exact",
    "promesse_core": "Promesse principale en 1 phrase",
    "sous_promesse": "Promesse secondaire",
    "prix": { "front_end": "Prix", "upsells": ["OTO1", "OTO2"], "bump": "Bump si présent", "recurring": "Récurrent si présent" },
    "garantie": "Durée et type",
    "bonuses": ["Bonus 1", "Bonus 2"],
    "format_produit": "Formation vidéo / ebook / logiciel / coaching...",
    "niche": "Niche principale"
  },
  "audience": {
    "profil_cible": "Description précise",
    "niveau_maturite": "froid / tiède / chaud",
    "age_approximatif": "tranche",
    "situation_actuelle": "Où en est la cible",
    "douleurs_adressees": ["Douleur 1", "Douleur 2", "Douleur 3"],
    "desirs_exploites": ["Désir 1", "Désir 2", "Désir 3"],
    "peurs_leverees": ["Peur 1", "Peur 2"],
    "reve_vendu": "L'état idéal promis"
  },
  "copy_intelligence": {
    "angle_principal": "fear / greed / curiosity / identity / urgency / social_proof",
    "angle_description": "Explication",
    "structure_copy": "VSL / long-form / vidéo+texte / autre",
    "triggers_emotionnels": ["Trigger 1", "Trigger 2", "Trigger 3"],
    "objections_traitees": ["Objection 1", "Objection 2"],
    "preuves_sociales": ["Preuve 1", "Preuve 2"],
    "urgence_rarete": "Description",
    "phrases_cles": ["Phrase 1", "Phrase 2", "Phrase 3"],
    "story_arc": "Résumé narratif"
  },
  "gaps_et_faiblesses": {
    "objections_non_traitees": ["Objection 1", "Objection 2"],
    "angles_inexploites": ["Angle 1", "Angle 2"],
    "faiblesses_lp": ["Faiblesse 1", "Faiblesse 2"],
    "ce_que_toi_tu_peux_exploiter": ["Avantage 1", "Avantage 2", "Avantage 3"]
  },
  "strategie_contenu": {
    "angles_video": [
      { "titre": "Titre YouTube", "angle": "Angle", "hook_30s": "Hook mot pour mot", "pourquoi_ca_marche": "Raison", "lien_offre": "Lien naturel" },
      { "titre": "Titre 2", "angle": "Angle 2", "hook_30s": "Hook 2", "pourquoi_ca_marche": "Raison 2", "lien_offre": "Lien 2" },
      { "titre": "Titre 3", "angle": "Angle 3", "hook_30s": "Hook 3", "pourquoi_ca_marche": "Raison 3", "lien_offre": "Lien 3" },
      { "titre": "Titre 4", "angle": "Angle 4", "hook_30s": "Hook 4", "pourquoi_ca_marche": "Raison 4", "lien_offre": "Lien 4" },
      { "titre": "Titre 5", "angle": "Angle 5", "hook_30s": "Hook 5", "pourquoi_ca_marche": "Raison 5", "lien_offre": "Lien 5" }
    ],
    "meilleur_trafic": ["Source 1", "Source 2"],
    "audiences_chaudes": ["Audience 1", "Audience 2"],
    "cta_naturels": ["CTA 1", "CTA 2"],
    "compliance_risks": []
  },
  "score_affilie": {
    "potentiel_conversion": 8, "potentiel_conversion_raison": "Raison",
    "facilite_promotion": 7, "facilite_promotion_raison": "Raison",
    "qualite_offre": 8, "qualite_offre_raison": "Raison",
    "score_global": 7.7,
    "verdict": "Verdict 1 phrase",
    "recommandation": "go / go_avec_reserves / no_go",
    "reserves": []
  },
  "brief_studio": {
    "titre_suggere": "Titre YouTube clé",
    "brief_video": "Brief 150 mots",
    "cta_fin_video": "CTA exact"
  }
}
CONTRAINTES : JSON valide, angles_video = 5, scores = décimaux.`;
}

function buildInfoProduitPrompt(url, pagesCrawled, rawContent, vslTranscript, vslPlatform, enrichments) {
  const enrichStr = enrichments?.length
    ? `\n\n## CONTENUS COMPLÉMENTAIRES (enrichissements)\n${enrichments.map(e => `### ${e.type}: ${e.name}\n${e.content}`).join('\n\n')}`
    : '';

  return `Analyse approfondie de ce produit d'information pour en comprendre la structure complète et pouvoir créer une version concurrente/adaptée.

URL: ${url}

CONTENU LP (${pagesCrawled} pages):
${rawContent.slice(0, vslTranscript ? 8000 : 14000)}${vslTranscript ? `

---
## TRANSCRIPT VSL (${vslPlatform})
${vslTranscript.slice(0, 8000)}` : ''}${enrichStr}

---

Génère UNIQUEMENT ce JSON :
{
  "identite_produit": {
    "nom": "Nom du produit",
    "auteur": "Auteur/créateur",
    "categorie": "Formation / Coaching / Ebook / Logiciel / Mastermind...",
    "niche": "Niche principale",
    "sous_niche": "Sous-niche précise",
    "positionnement": "Comment ce produit se positionne sur le marché"
  },
  "contenu_produit": {
    "promesse_principale": "Ce que le client va obtenir / apprendre",
    "transformation": "Situation avant → situation après",
    "modules_ou_chapitres": ["Module/Chapitre 1", "Module/Chapitre 2", "Module/Chapitre 3"],
    "methode_pedagogique": "Comment le contenu est délivré (vidéos, PDF, live, communauté...)",
    "duree_acces": "Accès à vie / 12 mois / etc.",
    "ce_que_le_client_apprend_vraiment": "Au-delà du marketing, ce que le produit délivre concrètement",
    "niveau_requis": "Débutant / Intermédiaire / Avancé",
    "livrables_concrets": ["Ce que le client reçoit 1", "Ce que le client reçoit 2"]
  },
  "structure_offre": {
    "prix_front_end": "Prix principal",
    "upsells": ["OTO1 — description + prix", "OTO2 — description + prix"],
    "bump": "Order bump si présent",
    "recurring": "Récurrent si présent",
    "garantie": "Durée et conditions",
    "bonuses": ["Bonus 1 — valeur", "Bonus 2 — valeur"],
    "valeur_percue_totale": "Total valeur affiché"
  },
  "marketing_et_copy": {
    "angle_principal": "L'angle marketing dominant",
    "big_idea": "L'idée centrale qui différencie ce produit",
    "promesse_irresistible": "La promesse la plus forte de la LP",
    "preuve_sociale": ["Type de preuve 1", "Type de preuve 2"],
    "credibilite_auteur": "Comment l'auteur établit sa crédibilité",
    "urgence_rarete": "Mécanisme d'urgence"
  },
  "marche_et_opportunite": {
    "taille_marche": "Estimation de la taille du marché",
    "competition": "Niveau de compétition — forte / moyenne / faible",
    "gaps_du_marche": ["Ce qui manque 1", "Ce qui manque 2"],
    "tendance": "En croissance / stable / déclin",
    "opportunite_geographique": "Marchés non exploités (FR, ES, DE...)"
  },
  "analyse_differenciante": {
    "forces": ["Force 1", "Force 2", "Force 3"],
    "faiblesses": ["Faiblesse 1", "Faiblesse 2"],
    "ce_qui_manque": ["Angle inexploité 1", "Angle inexploité 2"],
    "ameliorations_possibles": ["Comment améliorer 1", "Comment améliorer 2"]
  },
  "plan_clonage": {
    "faisabilite": "Facile / Moyen / Difficile",
    "faisabilite_raison": "Pourquoi",
    "competences_requises": ["Compétence 1", "Compétence 2"],
    "temps_creation_estime": "X semaines/mois",
    "elements_cles_a_reproduire": ["Élément 1", "Élément 2", "Élément 3"],
    "elements_a_ameliorer": ["Amélioration 1", "Amélioration 2"],
    "angle_differenciation_recommande": "Comment se différencier de l'original",
    "marche_cible_recommande": "Quel marché/audience cibler en priorité"
  },
  "score_clonabilite": {
    "potentiel_marche": 8, "potentiel_marche_raison": "Raison",
    "faisabilite_technique": 7, "faisabilite_technique_raison": "Raison",
    "opportunite_differenciation": 9, "opportunite_differenciation_raison": "Raison",
    "score_global": 8.0,
    "verdict": "Verdict 1 phrase",
    "recommandation": "go / go_avec_reserves / no_go"
  }
}
CONTRAINTES : JSON valide, scores = décimaux, modules_ou_chapitres déduire du transcript/LP.`;
}

// ── Analysis pipeline ────────────────────────────────────────────────────────
async function runAnalysis(id, url, mode) {
  const setJob = (status, progress, step, extra = {}) => {
    jobs.set(id, { status, progress, step, ...extra });
    db.prepare('UPDATE offers SET status=? WHERE id=?').run(status, id);
  };

  try {
    // 1. Crawl
    setJob('running', 10, '🌐 Crawl de la landing page...');
    let rawContent = '', pagesCrawled = 0;
    try {
      const result = await crawlSite(url, { limit: 30, depth: 3, render: false, timeoutMs: 120000 });
      rawContent = result.markdown;
      pagesCrawled = result.pages;
      db.prepare('UPDATE offers SET pages_crawled=?, raw_content=? WHERE id=?').run(pagesCrawled, rawContent, id);
      setJob('running', 35, `✅ ${pagesCrawled} pages crawlées`);
    } catch(e) { throw new Error(`Crawl échoué: ${e.message}`); }

    // 2. VSL detection
    setJob('running', 38, '🎥 Détection VSL...');
    let vslTranscript = null, vslPlatform = null, vslAnalysis = null;
    try {
      const vslResult = await extractVslFromUrl(url);
      if (vslResult) {
        vslTranscript = vslResult.transcript;
        vslPlatform = vslResult.video.platform;
        db.prepare('UPDATE offers SET vsl_platform=?, vsl_transcript=? WHERE id=?').run(vslPlatform, vslTranscript, id);
        setJob('running', 42, `✅ VSL ${vslPlatform} transcrite (~${Math.round(vslTranscript.length/5)} mots)`);
      } else {
        setJob('running', 42, '— Pas de VSL détectée');
      }
    } catch(e) {
      console.warn('[VSL]', e.message);
      setJob('running', 42, '⚠️ VSL non accessible');
    }

    // 3. VSL Analysis (si transcript disponible)
    if (vslTranscript) {
      setJob('running', 48, '🎬 Analyse VSL en cours...');
      try {
        vslAnalysis = await analyzeVsl(vslTranscript, vslPlatform, url);
        db.prepare('UPDATE offers SET vsl_analysis=? WHERE id=?').run(JSON.stringify(vslAnalysis), id);
        setJob('running', 58, '✅ Analyse VSL terminée');
      } catch(e) {
        console.warn('[VSL Analysis]', e.message);
        setJob('running', 58, '⚠️ Analyse VSL échouée');
      }
    }

    // 4. Main analysis
    setJob('running', 60, `🧠 Analyse ${mode === 'info_produit' ? 'Info Produit' : 'Affiliation'} en cours...`);
    const enrichments = JSON.parse(db.prepare('SELECT enrichments FROM offers WHERE id=?').get(id)?.enrichments || '[]');
    const userPrompt = mode === 'info_produit'
      ? buildInfoProduitPrompt(url, pagesCrawled, rawContent, vslTranscript, vslPlatform, enrichments)
      : buildAffiliationPrompt(url, pagesCrawled, rawContent, vslTranscript, vslPlatform);

    const system = mode === 'info_produit'
      ? `Tu es un expert en analyse de produits d'information et en création de formations. Tu déconstruis des infoproduits pour comprendre leur structure et créer des versions adaptées/améliorées. Tu réponds UNIQUEMENT en JSON valide.`
      : `Tu es un expert en affiliation marketing avec 20 ans d'expérience. Tu analyses des offres pour donner une intelligence complète aux affiliés. Tu réponds UNIQUEMENT en JSON valide.`;

    const rawText = await callClaude(system, userPrompt, 10000);
    const analysis = parseJSON(rawText);

    db.prepare(`UPDATE offers SET status='completed', analysis=?, vsl_analysis=?, completed_at=CURRENT_TIMESTAMP WHERE id=?`)
      .run(JSON.stringify(analysis), vslAnalysis ? JSON.stringify(vslAnalysis) : null, id);

    setJob('completed', 100, '✅ Analyse terminée', { result: analysis, vslAnalysis });
    console.log(`✅ Offer decoded: ${url} [${mode}]`);

  } catch(err) {
    console.error(`❌ Analysis failed:`, err.message);
    db.prepare("UPDATE offers SET status='error', error=? WHERE id=?").run(err.message, id);
    setJob('error', 0, '❌ Erreur', { error: err.message });
  }
}

// ── Express ──────────────────────────────────────────────────────────────────
const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.static(join(__dirname, 'public')));
app.use((req, res, next) => { res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type'); next(); });

// List
app.get('/api/offers', (req, res) => {
  const rows = db.prepare(`
    SELECT id, url, domain, mode, status, pages_crawled, created_at, completed_at,
      json_extract(analysis, '$.snapshot.nom_offre') as nom_offre,
      json_extract(analysis, '$.identite_produit.nom') as nom_produit,
      json_extract(analysis, '$.snapshot.niche') as niche_affil,
      json_extract(analysis, '$.identite_produit.niche') as niche_produit,
      json_extract(analysis, '$.score_affilie.score_global') as score_affil,
      json_extract(analysis, '$.score_clonabilite.score_global') as score_clone,
      json_extract(analysis, '$.score_affilie.recommandation') as reco_affil,
      json_extract(analysis, '$.score_clonabilite.recommandation') as reco_clone,
      vsl_platform
    FROM offers ORDER BY created_at DESC LIMIT 50
  `).all();
  res.json(rows.map(r => ({
    ...r,
    nom_offre: r.nom_offre || r.nom_produit || r.domain,
    niche: r.niche_affil || r.niche_produit,
    score_global: r.score_affil || r.score_clone,
    recommandation: r.reco_affil || r.reco_clone,
  })));
});

// Get single
app.get('/api/offers/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM offers WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  try { row.analysis = JSON.parse(row.analysis); } catch(e) {}
  try { row.vsl_analysis = JSON.parse(row.vsl_analysis); } catch(e) {}
  try { row.enrichments = JSON.parse(row.enrichments); } catch(e) { row.enrichments = []; }
  res.json(row);
});

// Create
app.post('/api/offers', (req, res) => {
  const { url, mode = 'affiliation' } = req.body;
  if (!url) return res.status(400).json({ error: 'url is required' });
  let domain;
  try { domain = new URL(url).hostname; } catch(e) { return res.status(400).json({ error: 'URL invalide' }); }
  const id = randomUUID();
  db.prepare('INSERT INTO offers (id, url, domain, mode) VALUES (?, ?, ?, ?)').run(id, url, domain, mode);
  jobs.set(id, { status: 'pending', progress: 0, step: 'En attente...' });
  res.json({ id, status: 'pending' });
  setImmediate(() => runAnalysis(id, url, mode));
});

// Status
app.get('/api/offers/:id/status', (req, res) => {
  const job = jobs.get(req.params.id);
  if (job) return res.json(job);
  const row = db.prepare('SELECT status, error FROM offers WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json({ status: row.status, progress: row.status === 'completed' ? 100 : 0, error: row.error });
});

// Enrich (upload file or text)
app.post('/api/offers/:id/enrich', upload.single('file'), async (req, res) => {
  const row = db.prepare('SELECT enrichments, status FROM offers WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });

  let enrichments = [];
  try { enrichments = JSON.parse(row.enrichments || '[]'); } catch(e) {}

  let newEntry;
  if (req.file) {
    // File upload
    const { originalname, mimetype, path: filePath } = req.file;
    let content = '';
    if (mimetype === 'text/plain' || originalname.endsWith('.txt') || originalname.endsWith('.md')) {
      const { readFileSync } = await import('fs');
      content = readFileSync(filePath, 'utf8').slice(0, 30000);
    } else if (mimetype === 'application/pdf') {
      // Extract text from PDF using pdftotext
      const { execSync } = await import('child_process');
      try {
        content = execSync(`pdftotext "${filePath}" -`, { timeout: 30000 }).toString().slice(0, 30000);
      } catch(e) { content = `[PDF: ${originalname} — extraction texte échouée]`; }
    } else {
      content = `[Fichier: ${originalname} — ${mimetype}]`;
    }
    newEntry = { id: randomUUID(), type: 'file', name: originalname, content, addedAt: new Date().toISOString() };
  } else if (req.body.text) {
    newEntry = { id: randomUUID(), type: 'text', name: req.body.name || 'Texte', content: req.body.text.slice(0, 30000), addedAt: new Date().toISOString() };
  } else if (req.body.url) {
    // Fetch URL content
    try {
      const r = await fetch(req.body.url, { headers: {'User-Agent':'Mozilla/5.0'}, signal: AbortSignal.timeout(15000) });
      const text = await r.text();
      newEntry = { id: randomUUID(), type: 'url', name: req.body.url, content: text.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').slice(0, 30000), addedAt: new Date().toISOString() };
    } catch(e) { return res.status(400).json({ error: 'URL inaccessible' }); }
  } else {
    return res.status(400).json({ error: 'file, text ou url requis' });
  }

  enrichments.push(newEntry);
  db.prepare('UPDATE offers SET enrichments=? WHERE id=?').run(JSON.stringify(enrichments), req.params.id);
  res.json({ ok: true, enrichment: newEntry, total: enrichments.length });
});

// Re-analyze with enrichments
app.post('/api/offers/:id/reanalyze', (req, res) => {
  const row = db.prepare('SELECT * FROM offers WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  db.prepare("UPDATE offers SET status='pending' WHERE id=?").run(req.params.id);
  jobs.set(req.params.id, { status: 'pending', progress: 0, step: 'Re-analyse...' });
  res.json({ ok: true });
  setImmediate(() => runAnalysis(req.params.id, row.url, row.mode));
});

// Clone & Adapt
app.post('/api/offers/:id/clone', async (req, res) => {
  const row = db.prepare('SELECT * FROM offers WHERE id=?').get(req.params.id);
  if (!row || row.status !== 'completed') return res.status(400).json({ error: 'Analyse non terminée' });
  const { brief = '' } = req.body;
  let analysis; try { analysis = JSON.parse(row.analysis); } catch(e) { return res.status(400).json({ error: 'Analyse invalide' }); }
  let vslAnalysis; try { vslAnalysis = JSON.parse(row.vsl_analysis); } catch(e) {}

  const isInfoProduit = row.mode === 'info_produit';

  const system = `Tu es un expert en copywriting et création de produits d'information. Tu crées des copies/adaptations d'offres sur la base d'analyses existantes. Tu réponds UNIQUEMENT en JSON valide.`;

  const contextBlock = isInfoProduit ? `
## PRODUIT ANALYSÉ
${JSON.stringify({ identite: analysis.identite_produit, contenu: analysis.contenu_produit, structure: analysis.structure_offre, plan_clonage: analysis.plan_clonage }, null, 2).slice(0, 4000)}` : `
## OFFRE ANALYSÉE
${JSON.stringify({ snapshot: analysis.snapshot, audience: analysis.audience, copy: analysis.copy_intelligence, gaps: analysis.gaps_et_faiblesses }, null, 2).slice(0, 4000)}`;

  const vslBlock = vslAnalysis ? `\n## STRUCTURE VSL ORIGINALE\n${JSON.stringify({ hook: vslAnalysis.hook_analyse, frameworks: vslAnalysis.frameworks_identifies, storytelling: vslAnalysis.storytelling, phrases: vslAnalysis.phrases_qui_font_mouche }, null, 2).slice(0, 2000)}` : '';

  const clonePrompt = isInfoProduit ? `
## BRIEF D'ADAPTATION
${brief || "Créer une version améliorée pour le marché francophone"}

Génère UNIQUEMENT ce JSON :
{
  "nom_produit": "Nom du nouveau produit",
  "tagline": "Tagline accrocheuse",
  "positionnement": "Comment ce produit se positionne différemment",
  "promesse_principale": "La promesse centrale (améliorée)",
  "transformation": "Avant → Après client",
  "plan_formation": [
    { "module": "Module 1", "titre": "Titre", "contenu": "Ce qui est couvert", "livrable": "Ce que l'élève obtient" },
    { "module": "Module 2", "titre": "Titre", "contenu": "Ce qui est couvert", "livrable": "Ce que l'élève obtient" },
    { "module": "Module 3", "titre": "Titre", "contenu": "Ce qui est couvert", "livrable": "Ce que l'élève obtient" },
    { "module": "Module 4", "titre": "Titre", "contenu": "Ce qui est couvert", "livrable": "Ce que l'élève obtient" }
  ],
  "structure_prix": {
    "front_end": "Prix et nom",
    "upsell_1": "OTO1 — description + prix recommandé",
    "upsell_2": "OTO2 — description + prix recommandé",
    "garantie": "Garantie recommandée"
  },
  "bonuses_suggeres": ["Bonus 1 — valeur", "Bonus 2 — valeur", "Bonus 3 — valeur"],
  "copy_page_de_vente": {
    "headline": "Headline principal (max 12 mots)",
    "subheadline": "Sous-titre (1-2 phrases)",
    "bullets": ["✅ Bénéfice 1", "✅ Bénéfice 2", "✅ Bénéfice 3", "✅ Bénéfice 4", "✅ Bénéfice 5"],
    "cta": "Texte CTA principal"
  },
  "hook_vsl": "Hook d'ouverture VSL 30-45s (mot pour mot)",
  "angle_marketing": "L'angle différenciant recommandé",
  "audience_cible": "Profil précis de l'audience cible",
  "canaux_recommandes": ["Canal 1", "Canal 2", "Canal 3"],
  "notes_adaptation": "Explication des choix d'adaptation (3-5 phrases)"
}` : `
## BRIEF D'ADAPTATION
${brief || "Adapter au marché francophone, ton naturel et direct"}

Génère UNIQUEMENT ce JSON :
{
  "headline": "Headline principal (max 12 mots)",
  "subheadline": "Sous-titre (1-2 phrases)",
  "angle": "Description de l'angle",
  "hook_video": "Hook 30-45s mot pour mot",
  "bullets": ["✅ Bénéfice 1", "✅ Bénéfice 2", "✅ Bénéfice 3", "✅ Bénéfice 4", "✅ Bénéfice 5"],
  "cta_principal": "Texte CTA (5-8 mots)",
  "email_lancement": { "objet": "Objet email (max 50 chars)", "corps": "Corps 150-200 mots" },
  "annonce_fb": { "accroche": "Première ligne (max 15 mots)", "texte": "Corps 100-150 mots", "cta": "Texte CTA" },
  "variations_headline": ["Variante 1", "Variante 2", "Variante 3"],
  "notes_adaptation": "Explication des choix (3-5 phrases)"
}`;

  try {
    const raw = await callClaude(system, contextBlock + vslBlock + clonePrompt, 5000);
    const result = parseJSON(raw);
    res.json({ success: true, result, brief, mode: row.mode });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Delete
app.delete('/api/offers/:id', (req, res) => {
  db.prepare('DELETE FROM offers WHERE id=?').run(req.params.id);
  jobs.delete(req.params.id);
  res.json({ ok: true });
});

app.delete('/api/offers/:id/enrichments/:eid', (req, res) => {
  const row = db.prepare('SELECT enrichments FROM offers WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  let enrichments = [];
  try { enrichments = JSON.parse(row.enrichments || '[]'); } catch(e) {}
  enrichments = enrichments.filter(e => e.id !== req.params.eid);
  db.prepare('UPDATE offers SET enrichments=? WHERE id=?').run(JSON.stringify(enrichments), req.params.id);
  res.json({ ok: true });
});

app.listen(PORT, () => console.log(`🔍 Offer Decoder running on port ${PORT}`));

// Rabbit Hole — envoie les données de l'offre pour analyse avatar
app.post('/api/offers/:id/rabbit-hole', async (req, res) => {
  const row = db.prepare('SELECT * FROM offers WHERE id=?').get(req.params.id);
  if (!row || row.status !== 'completed') return res.status(400).json({ error: 'Analyse non terminée' });
  let analysis; try { analysis = JSON.parse(row.analysis); } catch(e) { return res.status(400).json({ error: 'Analyse invalide' }); }

  const snapshot = analysis.snapshot || analysis.identite_produit || {};
  const audience = analysis.audience || analysis.cible || {};

  const niche = snapshot.niche || snapshot.marche_cible || row.domain;
  const painPoints = audience.pain_points || audience.frustrations || [];
  const desires = audience.desires || audience.aspirations || [];
  const subreddits = audience.subreddits_cibles || [];
  const keywords = [...painPoints, ...desires].slice(0, 6);

  try {
    const rhRes = await fetch('http://localhost:3000/api/dossiers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-auth-token': '587d9620ccc4cb8381fd5d834eeafaa9' },
      body: JSON.stringify({ niche, keywords, subreddits, depth: 'deep', offer_url: row.url })
    });
    const data = await rhRes.json();
    res.json({ ok: true, id: data.id, niche });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Market Pulse ─────────────────────────────────────────────────────────────

app.post('/api/offers/:id/market-pulse', async (req, res) => {
  const row = db.prepare('SELECT * FROM offers WHERE id=?').get(req.params.id);
  if (!row || row.status !== 'completed') return res.status(400).json({ error: 'Analyse non terminee' });
  let analysis; try { analysis = JSON.parse(row.analysis); } catch(e) { return res.status(400).json({ error: 'Analyse invalide' }); }

  const snapshot = analysis.snapshot || analysis.identite_produit || {};
  const niche = snapshot.niche || row.domain;
  const keyword = snapshot.nom_offre || niche || row.domain;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const send = (step, data) => { res.write('data: ' + JSON.stringify({ step, ...data }) + '\n\n'); };

  try {
    // 1) News FIRST
    let news = null;
    try {
      send('news', { status: 'loading', msg: 'Actualités récentes...' });
      send('sub', { step_id: 'news', msg: '🔍 Brave News en cours...' });
      const newsQuery = niche || keyword.split(' ').slice(0, 3).join(' ');
      news = await fetchNews(newsQuery);
      send('sub', { step_id: 'news', msg: '✅ ' + (news?.articles?.length || 0) + ' articles · source : ' + (news?.source || '?') });
      send('news', { status: 'done', data: news });
    } catch(e) {
      send('sub', { step_id: 'news', msg: '⚠️ Erreur : ' + e.message });
      send('news', { status: 'done', data: null });
    }

    // 2) Trends SECOND
    let trends = null;
    try {
      send('trends', { status: 'loading', msg: 'Volume de contenu (Brave Search)...' });
      send('sub', { step_id: 'trends', msg: '🔍 Requête 24h en cours...' });
      trends = await fetchGoogleTrends(keyword);
      if (trends) {
        send('sub', { step_id: 'trends', msg: '✅ ' + trends.counts.day + '/24h · ' + trends.counts.week + '/sem · ' + trends.counts.month + '/mois · tendance : ' + trends.trend.label });
      } else {
        send('sub', { step_id: 'trends', msg: '⚠️ Aucune donnée disponible' });
      }
      send('trends', { status: 'done', data: trends });
    } catch(e) {
      send('sub', { step_id: 'trends', msg: '⚠️ Erreur : ' + e.message });
      send('trends', { status: 'done', data: null });
    }

    // 3) Analysis with whatever we got
    send('analysis', { status: 'loading', msg: 'Synthèse Claude...' });
    send('sub', { step_id: 'analysis', msg: '🤖 Envoi du contexte à Claude Sonnet...' });
    const offerData = { nom_offre: snapshot.nom_offre || row.domain, domain: row.domain, niche };
    const pulse = await analyzeMarketPulse(offerData, trends, news);
    send('sub', { step_id: 'analysis', msg: '✅ Score : ' + (pulse?.score_opportunite || '?') + '/10 · ' + (pulse?.verdict || '') });
    send('analysis', { status: 'done', data: pulse });

    send('complete', { trends, news, pulse });
  } catch(e) {
    send('error', { msg: e.message });
  }
  res.end();
});


