const fs=require("fs");
const a=fs.readFileSync(process.argv[2],"utf8"), b=fs.readFileSync(process.argv[3],"utf8");
// split into rules on "}" keeping delimiter
const sp=s=>s.match(/[^}]*\}?/g).filter(x=>x.length);
const A=sp(a), B=sp(b);
console.log("rulesA="+A.length+" rulesB="+B.length);
const n=Math.max(A.length,B.length);
let shown=0;
for(let i=0;i<n;i++){
  if(A[i]!==B[i]){
    console.log("--- rule "+i+" ---");
    console.log("A: "+(A[i]===undefined?"<none>":A[i]));
    console.log("B: "+(B[i]===undefined?"<none>":B[i]));
    if(++shown>8) break;
  }
}
