const express = require('express');
const mysql   = require('mysql2');
const cors    = require('cors');
const app     = express();
app.use(cors()); app.use(express.json()); app.use(express.static('public'));

const db = mysql.createConnection({
  host:'localhost', user:'root', password:'Nisha@7226', database:'sonata_db'
});
db.connect(err => {
  if(err){ console.error('❌ DB Error:', err.message); return; }
  console.log('✅ Connected to sonata_db');
});

// ── helper ──
const q = (sql, params=[]) => new Promise((res,rej) =>
  db.query(sql, params, (err,r) => err ? rej(err) : res(r)));

// ── DASHBOARD STATS ──
app.get('/stats', async (req,res) => {
  try {
    const [songs]    = await q('SELECT COUNT(*) c FROM songs');
    const [artists]  = await q('SELECT COUNT(*) c FROM artists');
    const [albums]   = await q('SELECT COUNT(*) c FROM albums');
    const [playlists]= await q('SELECT COUNT(*) c FROM playlists');
    const [plays]    = await q('SELECT SUM(play_count) c FROM songs');
    const [avgRat]   = await q('SELECT ROUND(AVG(stars),1) c FROM ratings');
    const topSongs   = await q('SELECT title, play_count FROM songs ORDER BY play_count DESC LIMIT 8');
    const topGenres  = await q(`SELECT g.name, SUM(s.play_count) total
      FROM songs s JOIN genres g ON s.genre_id=g.id GROUP BY g.name ORDER BY total DESC LIMIT 6`);
    const ratingDist = await q(`SELECT stars, COUNT(*) cnt FROM ratings GROUP BY stars ORDER BY stars`);
    const recentPlays= await q(`SELECT s.title, a.name artist, lh.played_at
      FROM listening_history lh JOIN songs s ON lh.song_id=s.id
      LEFT JOIN artists a ON s.artist_id=a.id ORDER BY lh.played_at DESC LIMIT 7`);
    res.json({
      counts:{ songs:songs.c, artists:artists.c, albums:albums.c,
               playlists:playlists.c, plays:plays.c||0, avg_rating:avgRat.c||0 },
      topSongs, topGenres, ratingDist, recentPlays
    });
  } catch(e){ res.json({error:e.message}); }
});

// ── SONGS (from view) ──
app.get('/songs', async (req,res) => {
  try {
    const {search, genre, artist, year} = req.query;
    let sql = 'SELECT * FROM v_song_details WHERE 1=1';
    const p = [];
    if(search){ sql+=' AND (title LIKE ? OR artist_name LIKE ?)'; p.push(`%${search}%`,`%${search}%`); }
    if(genre)  { sql+=' AND genre_name = ?'; p.push(genre); }
    if(artist) { sql+=' AND artist_name LIKE ?'; p.push(`%${artist}%`); }
    if(year)   { sql+=' AND release_year = ?'; p.push(year); }
    sql += ' ORDER BY title';
    res.json(await q(sql,p));
  } catch(e){ res.json([]); }
});

app.post('/songs', async (req,res) => {
  const {title,artist_id,album_id,genre_id,duration_sec,release_date,preview_url} = req.body;
  try {
    const r = await q('INSERT INTO songs (title,artist_id,album_id,genre_id,duration_sec,release_date,preview_url) VALUES (?,?,?,?,?,?,?)',
      [title,artist_id||null,album_id||null,genre_id||null,duration_sec||180,release_date||null,preview_url||null]);
    res.json({id:r.insertId, title});
  } catch(e){ res.json({error:e.message}); }
});

app.put('/songs/:id', async (req,res) => {
  const {title,artist_id,album_id,genre_id,preview_url} = req.body;
  try {
    await q('UPDATE songs SET title=?,artist_id=?,album_id=?,genre_id=?,preview_url=? WHERE id=?',
      [title,artist_id||null,album_id||null,genre_id||null,preview_url||null,req.params.id]);
    res.json({success:true});
  } catch(e){ res.json({error:e.message}); }
});

app.delete('/songs/:id', async (req,res) => {
  try {
    await q('DELETE FROM ratings WHERE song_id=?',[req.params.id]);
    await q('DELETE FROM playlist_songs WHERE song_id=?',[req.params.id]);
    await q('DELETE FROM song_moods WHERE song_id=?',[req.params.id]);
    await q('DELETE FROM songs WHERE id=?',[req.params.id]);
    res.json({success:true});
  } catch(e){ res.json({error:e.message}); }
});

// ── ARTISTS ──
app.get('/artists', async (req,res) => {
  try {
    const rows = await q(`SELECT ar.*,
      COUNT(DISTINCT s.id) song_count, COUNT(DISTINCT al.id) album_count
      FROM artists ar
      LEFT JOIN songs s ON s.artist_id=ar.id
      LEFT JOIN albums al ON al.artist_id=ar.id
      GROUP BY ar.id ORDER BY ar.name`);
    res.json(rows);
  } catch(e){ res.json([]); }
});

app.post('/artists', async (req,res) => {
  const {name,country,debut_year,bio} = req.body;
  try {
    const r = await q('INSERT INTO artists (name,country,debut_year,bio) VALUES (?,?,?,?)',
      [name,country||null,debut_year||null,bio||null]);
    res.json({id:r.insertId,name});
  } catch(e){ res.json({error:e.message}); }
});

// ── ALBUMS ──
app.get('/albums', async (req,res) => {
  try {
    res.json(await q('SELECT al.*,ar.name artist_name FROM albums al LEFT JOIN artists ar ON al.artist_id=ar.id ORDER BY al.title'));
  } catch(e){ res.json([]); }
});

app.post('/albums', async (req,res) => {
  const {title,artist_id,release_year} = req.body;
  try {
    const r = await q('INSERT INTO albums (title,artist_id,release_year) VALUES (?,?,?)',[title,artist_id||null,release_year||null]);
    res.json({id:r.insertId,title});
  } catch(e){ res.json({error:e.message}); }
});

// ── GENRES ──
app.get('/genres', async (req,res) => {
  try { res.json(await q('SELECT * FROM genres ORDER BY name')); }
  catch(e){ res.json([]); }
});

// ── PLAYLISTS ──
app.get('/playlists', async (req,res) => {
  try {
    const pls = await q(`SELECT pl.*, u.display_name owner_name, COUNT(ps.id) track_count
      FROM playlists pl
      LEFT JOIN app_users u ON pl.owner_id=u.id
      LEFT JOIN playlist_songs ps ON pl.id=ps.playlist_id
      GROUP BY pl.id ORDER BY pl.created_at DESC`);
    for(const pl of pls){
      pl.tracks = await q(`SELECT s.title, s.duration_sec, a.name artist_name, ps.position
        FROM playlist_songs ps JOIN songs s ON ps.song_id=s.id
        LEFT JOIN artists a ON s.artist_id=a.id
        WHERE ps.playlist_id=? ORDER BY ps.position`,[pl.id]);
    }
    res.json(pls);
  } catch(e){ res.json([]); }
});

app.post('/playlists', async (req,res) => {
  const {name,owner_id,description,is_public,is_collaborative} = req.body;
  try {
    const r = await q('INSERT INTO playlists (name,owner_id,description,is_public,is_collaborative) VALUES (?,?,?,?,?)',
      [name,owner_id||1,description||null,is_public?1:1,is_collaborative?1:0]);
    res.json({id:r.insertId,name});
  } catch(e){ res.json({error:e.message}); }
});

app.delete('/playlists/:id', async (req,res) => {
  try {
    await q('DELETE FROM playlist_songs WHERE playlist_id=?',[req.params.id]);
    await q('DELETE FROM playlists WHERE id=?',[req.params.id]);
    res.json({success:true});
  } catch(e){ res.json({error:e.message}); }
});

// ── LOG PLAY (triggers play_count++) ──
app.post('/play', async (req,res) => {
  const {song_id,user_id} = req.body;
  try {
    await q('INSERT INTO listening_history (song_id,user_id) VALUES (?,?)',[song_id,user_id||1]);
    res.json({success:true});
  } catch(e){ res.json({error:e.message}); }
});

// ── RATE SONG ──
app.post('/rate', async (req,res) => {
  const {song_id,user_id,stars} = req.body;
  try {
    await q('DELETE FROM ratings WHERE user_id=? AND song_id=?',[user_id||1,song_id]);
    await q('INSERT INTO ratings (user_id,song_id,stars) VALUES (?,?,?)',[user_id||1,song_id,stars]);
    res.json({success:true});
  } catch(e){ res.json({error:e.message}); }
});

// ── MOOD MIX GENERATOR ──
app.get('/moods', async (req,res) => {
  try { res.json(await q('SELECT * FROM moods')); }
  catch(e){ res.json([]); }
});

app.post('/mood-mix', async (req,res) => {
  const {mood_id, user_id} = req.body;
  try {
    // Composite score: mood_weight*1.0 + genre_affinity*0.8 + ln(play_count+1)*0.05
    const rows = await q(`
      SELECT s.id, s.title, ar.name artist_name, g.name genre_name,
             s.play_count, s.preview_url,
             sm.weight mood_weight,
             ROUND(sm.weight * 1.0 +
               COALESCE((
                 SELECT COUNT(*)/5.0 FROM listening_history lh2
                 JOIN songs s2 ON lh2.song_id=s2.id
                 WHERE lh2.user_id=? AND s2.genre_id=s.genre_id LIMIT 1
               ),0) * 0.8 +
               LOG(s.play_count+1) * 0.05, 3) final_score
      FROM song_moods sm
      JOIN songs s ON sm.song_id=s.id
      JOIN moods m ON sm.mood_id=m.id
      LEFT JOIN artists ar ON s.artist_id=ar.id
      LEFT JOIN genres g ON s.genre_id=g.id
      WHERE sm.mood_id=?
      ORDER BY final_score DESC
      LIMIT 10
    `,[user_id||1, mood_id]);
    res.json(rows);
  } catch(e){ res.json({error:e.message}); }
});

// ── SQL SHOWCASE (22 queries) ──
const showcaseQueries = [
  { id:1, cat:'JOIN', label:'Songs with Artist & Album',
    sql:`SELECT s.title, ar.name artist, al.title album, s.play_count FROM songs s LEFT JOIN artists ar ON s.artist_id=ar.id LEFT JOIN albums al ON s.album_id=al.id ORDER BY s.play_count DESC LIMIT 10` },
  { id:2, cat:'JOIN', label:'Playlist tracks with position',
    sql:`SELECT pl.name playlist, ps.position, s.title song, ar.name artist FROM playlist_songs ps JOIN playlists pl ON ps.playlist_id=pl.id JOIN songs s ON ps.song_id=s.id LEFT JOIN artists ar ON s.artist_id=ar.id ORDER BY pl.name, ps.position` },
  { id:3, cat:'AGGREGATE', label:'Songs per genre',
    sql:`SELECT g.name genre, COUNT(s.id) total_songs, SUM(s.play_count) total_plays FROM genres g LEFT JOIN songs s ON s.genre_id=g.id GROUP BY g.name ORDER BY total_plays DESC` },
  { id:4, cat:'AGGREGATE', label:'Top artists by play count',
    sql:`SELECT ar.name, COUNT(s.id) songs, SUM(s.play_count) total_plays, ROUND(AVG(r.stars),2) avg_rating FROM artists ar LEFT JOIN songs s ON s.artist_id=ar.id LEFT JOIN ratings r ON r.song_id=s.id GROUP BY ar.id ORDER BY total_plays DESC` },
  { id:5, cat:'AGGREGATE', label:'Rating distribution',
    sql:`SELECT stars, COUNT(*) votes, ROUND(COUNT(*)*100.0/(SELECT COUNT(*) FROM ratings),1) pct FROM ratings GROUP BY stars ORDER BY stars DESC` },
  { id:6, cat:'WINDOW', label:'Song rank by play_count per genre',
    sql:`SELECT title, genre_name, play_count, RANK() OVER (PARTITION BY genre_name ORDER BY play_count DESC) rnk FROM v_song_details ORDER BY genre_name, rnk` },
  { id:7, cat:'WINDOW', label:'Running total plays',
    sql:`SELECT title, artist_name, play_count, SUM(play_count) OVER (ORDER BY play_count DESC) running_total FROM v_song_details ORDER BY play_count DESC` },
  { id:8, cat:'WINDOW', label:'Dense rank all songs globally',
    sql:`SELECT title, artist_name, play_count, DENSE_RANK() OVER (ORDER BY play_count DESC) global_rank FROM v_song_details` },
  { id:9, cat:'SUBQUERY', label:'Songs above average play count',
    sql:`SELECT title, artist_name, play_count FROM v_song_details WHERE play_count > (SELECT AVG(play_count) FROM songs) ORDER BY play_count DESC` },
  { id:10, cat:'SUBQUERY', label:'Artists with above-avg song count',
    sql:`SELECT name, (SELECT COUNT(*) FROM songs WHERE artist_id=ar.id) song_count FROM artists ar WHERE (SELECT COUNT(*) FROM songs WHERE artist_id=ar.id) > (SELECT AVG(cnt) FROM (SELECT COUNT(*) cnt FROM songs GROUP BY artist_id) t)` },
  { id:11, cat:'VIEW', label:'Full song details from view',
    sql:`SELECT id, title, artist_name, album_title, genre_name, play_count, avg_rating, release_year FROM v_song_details ORDER BY play_count DESC` },
  { id:12, cat:'VIEW', label:'View filtered by genre',
    sql:`SELECT title, artist_name, genre_name, avg_rating FROM v_song_details WHERE genre_name='Bollywood' ORDER BY avg_rating DESC` },
  { id:13, cat:'ANTI-JOIN', label:'Songs never added to any playlist',
    sql:`SELECT s.title, ar.name artist FROM songs s LEFT JOIN artists ar ON s.artist_id=ar.id WHERE s.id NOT IN (SELECT DISTINCT song_id FROM playlist_songs)` },
  { id:14, cat:'ANTI-JOIN', label:'Artists with no ratings',
    sql:`SELECT ar.name FROM artists ar WHERE ar.id NOT IN (SELECT DISTINCT s.artist_id FROM songs s JOIN ratings r ON s.id=r.song_id WHERE s.artist_id IS NOT NULL)` },
  { id:15, cat:'JOIN', label:'Listening history with user and song',
    sql:`SELECT u.display_name, s.title, ar.name artist, lh.played_at FROM listening_history lh JOIN app_users u ON lh.user_id=u.id JOIN songs s ON lh.song_id=s.id LEFT JOIN artists ar ON s.artist_id=ar.id ORDER BY lh.played_at DESC LIMIT 15` },
  { id:16, cat:'AGGREGATE', label:'Top rated songs (min 2 ratings)',
    sql:`SELECT s.title, ar.name artist, ROUND(AVG(r.stars),2) avg_stars, COUNT(r.id) votes FROM ratings r JOIN songs s ON r.song_id=s.id LEFT JOIN artists ar ON s.artist_id=ar.id GROUP BY s.id HAVING votes>=1 ORDER BY avg_stars DESC` },
  { id:17, cat:'JOIN', label:'Song moods with weight',
    sql:`SELECT s.title, m.name mood, m.emoji, sm.weight FROM song_moods sm JOIN songs s ON sm.song_id=s.id JOIN moods m ON sm.mood_id=m.id ORDER BY sm.weight DESC` },
  { id:18, cat:'AGGREGATE', label:'Playlist stats',
    sql:`SELECT pl.name, u.display_name owner, COUNT(ps.id) tracks, pl.is_public, pl.is_collaborative FROM playlists pl LEFT JOIN app_users u ON pl.owner_id=u.id LEFT JOIN playlist_songs ps ON pl.id=ps.playlist_id GROUP BY pl.id ORDER BY tracks DESC` },
  { id:19, cat:'WINDOW', label:'Percentile rank of songs by plays',
    sql:`SELECT title, artist_name, play_count, ROUND(PERCENT_RANK() OVER (ORDER BY play_count)*100,1) percentile FROM v_song_details ORDER BY play_count DESC` },
  { id:20, cat:'SUBQUERY', label:'Most played song per artist',
    sql:`SELECT ar.name artist, s.title, s.play_count FROM songs s JOIN artists ar ON s.artist_id=ar.id WHERE s.play_count=(SELECT MAX(play_count) FROM songs s2 WHERE s2.artist_id=s.artist_id)` },
  { id:21, cat:'AGGREGATE', label:'User listening stats',
    sql:`SELECT u.display_name, COUNT(lh.id) total_plays, COUNT(DISTINCT lh.song_id) unique_songs FROM app_users u LEFT JOIN listening_history lh ON u.id=lh.user_id GROUP BY u.id ORDER BY total_plays DESC` },
  { id:22, cat:'JOIN', label:'Albums with song count and total plays',
    sql:`SELECT al.title album, ar.name artist, al.release_year, COUNT(s.id) songs, SUM(s.play_count) total_plays FROM albums al LEFT JOIN artists ar ON al.artist_id=ar.id LEFT JOIN songs s ON s.album_id=al.id GROUP BY al.id ORDER BY total_plays DESC` }
];

app.get('/showcase', (req,res) => res.json(showcaseQueries.map(({id,cat,label,sql})=>({id,cat,label,sql}))));

app.post('/showcase/run', async (req,res) => {
  const {id} = req.body;
  const qobj = showcaseQueries.find(x=>x.id===id);
  if(!qobj) return res.json({error:'Query not found'});
  try { res.json({rows: await q(qobj.sql), sql:qobj.sql, label:qobj.label}); }
  catch(e){ res.json({error:e.message}); }
});

// ── SEARCH SUGGEST ──
app.get('/suggest', async (req,res) => {
  const {q:term} = req.query;
  if(!term) return res.json([]);
  try {
    const rows = await q(`
      (SELECT title label,'song' type FROM songs WHERE title LIKE ? LIMIT 4)
      UNION (SELECT name,'artist' FROM artists WHERE name LIKE ? LIMIT 3)
      UNION (SELECT name,'genre' FROM genres WHERE name LIKE ? LIMIT 2)
      UNION (SELECT name,'mood' FROM moods WHERE name LIKE ? LIMIT 2)`
    ,[`%${term}%`,`%${term}%`,`%${term}%`,`%${term}%`]);
    res.json(rows);
  } catch(e){ res.json([]); }
});

// ── USERS ──
app.get('/users', async (req,res) => {
  try { res.json(await q('SELECT * FROM app_users')); }
  catch(e){ res.json([]); }
});

app.listen(3000, ()=>console.log('🚀 Sonata running at http://localhost:3000'));
