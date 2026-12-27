import {build} from 'esbuild';
import {mkdir,cp,rm} from 'node:fs/promises';
await rm('dist',{recursive:true,force:true});
await mkdir('dist/server',{recursive:true});
await build({
  entryPoints:['src/index.mjs'],
  outfile:'dist/server/index.js',
  bundle:true,
  format:'esm',
  platform:'browser',
  target:'es2022',
  loader:{'.html':'text','.css':'text','.json':'json'},
  plugins:[{
    name:'inline-ui',
    setup(b){
      b.onLoad({filter:/public\/app\.js$/},async args=>({
        contents:await (await import('node:fs/promises')).readFile(args.path,'utf8'),
        loader:'text'
      }));
    }
  }]
});
await cp('drizzle','dist/drizzle',{recursive:true});
console.log('Built server bundle and migrations.');
