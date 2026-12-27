import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import pg from 'pg';

const PG_SCHEMA=`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  password_hash TEXT,
  state TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE TABLE IF NOT EXISTS group_carts (
  code TEXT PRIMARY KEY,
  host_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  city TEXT NOT NULL,
  items TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS group_carts_host_idx ON group_carts(host_user_id);
`;

export function sqliteDatabase(file=':memory:'){
  if(file!==':memory:')mkdirSync(dirname(resolve(file)),{recursive:true});
  const db=new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
  db.exec(readFileSync(new URL('../drizzle/0000_users.sql',import.meta.url),'utf8'));
  return {
    backend:file===':memory:'?'sqlite-memory':'sqlite',
    prepare(sql){
      const statement=db.prepare(sql);
      const wrap=(args=[])=>({
        bind(...values){return wrap(values);},
        async first(){return statement.get(...args)??null;},
        async run(){const r=statement.run(...args);return {meta:{changes:Number(r.changes)}};},
        async all(){return {results:statement.all(...args)};}
      });
      return wrap();
    },
    async close(){db.close();}
  };
}

function toPgSql(sql){
  let idx=0;
  return sql.replace(/\?/g,()=>'$'+(++idx));
}

export async function postgresDatabase(connectionString){
  const isLocal=/localhost|127\.0\.0\.1/.test(connectionString)||/sslmode=disable/i.test(connectionString);
  const pool=new pg.Pool({connectionString,ssl:isLocal?false:{rejectUnauthorized:false},max:10});
  await pool.query(PG_SCHEMA);
  const normalizeErr=e=>{
    if(e?.code==='23505'){const err=new Error('UNIQUE constraint failed');err.cause=e;throw err;}
    throw e;
  };
  return {
    backend:'postgres',
    prepare(sql){
      const pgSql=toPgSql(sql);
      const wrap=(args=[])=>({
        bind(...values){return wrap(values);},
        async first(){
          try{const r=await pool.query(pgSql,args);return r.rows[0]??null;}
          catch(e){normalizeErr(e);}
        },
        async run(){
          try{const r=await pool.query(pgSql,args);return {meta:{changes:Number(r.rowCount??0)}};}
          catch(e){normalizeErr(e);}
        },
        async all(){
          try{const r=await pool.query(pgSql,args);return {results:r.rows};}
          catch(e){normalizeErr(e);}
        }
      });
      return wrap();
    },
    async close(){await pool.end();}
  };
}

function tursoArg(v){
  if(v===null||v===undefined)return {type:'null'};
  if(typeof v==='number')return Number.isInteger(v)?{type:'integer',value:String(v)}:{type:'float',value:v};
  return {type:'text',value:String(v)};
}

function tursoRow(cols,row){
  const obj={};
  for(let i=0;i<cols.length;i++){
    const cell=row[i];
    if(cell.type==='null')obj[cols[i].name]=null;
    else if(cell.type==='integer')obj[cols[i].name]=Number(cell.value);
    else if(cell.type==='float')obj[cols[i].name]=Number(cell.value);
    else obj[cols[i].name]=cell.value;
  }
  return obj;
}

export async function tursoDatabase(rawUrl,authToken){
  const httpUrl=rawUrl.replace(/^libsql:\/\//,'https://').replace(/\/$/,'')+'/v2/pipeline';
  const exec=async(sql,args=[])=>{
    const res=await fetch(httpUrl,{
      method:'POST',
      headers:{Authorization:'Bearer '+authToken,'Content-Type':'application/json'},
      body:JSON.stringify({requests:[{type:'execute',stmt:{sql,args:args.map(tursoArg)}},{type:'close'}]})
    });
    if(!res.ok)throw new Error('Turso HTTP '+res.status+': '+await res.text());
    const data=await res.json();
    const first=data.results?.[0];
    if(first?.type==='error')throw new Error(first.error?.message||'Turso query failed');
    return first.response.result;
  };
  const ddl=readFileSync(new URL('../drizzle/0000_users.sql',import.meta.url),'utf8').split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean);
  for(const stmt of ddl)await exec(stmt);
  return {
    backend:'turso',
    prepare(sql){
      const wrap=(args=[])=>({
        bind(...values){return wrap(values);},
        async first(){const r=await exec(sql,args);return r.rows.length?tursoRow(r.cols,r.rows[0]):null;},
        async run(){const r=await exec(sql,args);return {meta:{changes:Number(r.affected_row_count??0)}};},
        async all(){const r=await exec(sql,args);return {results:r.rows.map(row=>tursoRow(r.cols,row))};}
      });
      return wrap();
    },
    async close(){}
  };
}

export async function openDatabase({file=':memory:',env=process.env,forceLocal=false}={}){
  if(!forceLocal&&env.DATABASE_URL)return postgresDatabase(env.DATABASE_URL);
  if(!forceLocal&&env.TURSO_DATABASE_URL&&env.TURSO_AUTH_TOKEN)return tursoDatabase(env.TURSO_DATABASE_URL,env.TURSO_AUTH_TOKEN);
  return sqliteDatabase(file);
}
