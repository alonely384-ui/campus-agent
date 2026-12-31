import json,os,sqlite3,time,secrets,re,hashlib,mimetypes,sys
from pathlib import Path
from fastapi import FastAPI,Request
from fastapi.responses import HTMLResponse,Response,RedirectResponse,JSONResponse
from starlette.middleware.gzip import GZipMiddleware
from account18 import AccountService,Account18Error,_validate_username,_validate_password
root=Path(__file__).parent
db=Path(os.environ['HJ_DATABASE'])
origin=os.environ.get('HJ_ORIGIN','https://research-agent.top')
svc=AccountService(db)
cookie='hj3_sid'
def digest(s):return hashlib.sha256(s.encode()).hexdigest()
from contextlib import closing
with closing(sqlite3.connect(db)) as c, c:
 c.executescript("""
 CREATE TABLE IF NOT EXISTS invites(code TEXT PRIMARY KEY, used INTEGER);
 CREATE TABLE IF NOT EXISTS emails(email TEXT PRIMARY KEY, name TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS workspace(owner INTEGER,k TEXT,v TEXT,PRIMARY KEY(owner,k));
 """)
if __name__=='__main__' and sys.argv[1]=='invite':
 with svc._write_tx() as c:
  for _ in range(int(sys.argv[2])):
   code=secrets.token_urlsafe(15)
   c.execute("INSERT INTO invites(code) VALUES(?)",(digest(code),))
   print(code)
 sys.exit()
app=FastAPI(docs_url=None,redoc_url=None,openapi_url=None)
app.add_middleware(GZipMiddleware,minimum_size=900)
assets={'/'+p.relative_to(root).as_posix():p.read_bytes() for p in (root/'ui').rglob('*') if p.is_file() and p.suffix in {'.js','.css','.html','.svg','.png'}}
data=json.loads((root/'public.json').read_text('utf8'))
data['/writing/renderers']={}
def denial(msg='操作未完成，请重试',status=400):return JSONResponse(dict(error=msg),status_code=status)
def principal(r):return svc.principal_for_token(r.cookies.get(cookie))
def nonce(r):return digest('v3-write:'+r.cookies.get(cookie,''))
@app.middleware('http')
async def protect(r,call):
 if r.method=='POST':
  route_path=r.url.path.removeprefix(r.scope.get('root_path',''))
  content_type=r.headers.get('content-type','').split(';',1)[0].strip()
  expected='application/pdf' if route_path=='/documents/upload' else 'application/json'
  multipart=route_path=='/graph/local/upload' and content_type=='multipart/form-data'
  if r.headers.get('origin')!=origin or (not multipart and content_type!=expected):return denial('请从本站操作',403)
 res=await call(r)
 res.headers.update({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"})
 if r.url.path.startswith('/ui/') and r.url.path.endswith(('.svg','.css','.png','.js')) and res.status_code==200:res.headers['Cache-Control']='private,max-age=60'
 return res
@app.post('/auth/{action}')
def auth(action:str,r:Request,body:dict):
 token=r.cookies.get(cookie)
 if action=='logout':
  svc.logout(token)
  res=JSONResponse({'ok':True});res.delete_cookie(cookie,path='/v3/');return res
 if action not in ('login','register','guest'):return denial()
 name=str(body.get('name','')).strip()
 pw=str(body.get('password',''))
 email=str(body.get('email','')).lower().strip()
 if len(name)>254 or len(pw)>128:return denial('账号或密码格式不正确')
 try:
  if action=='register':
   if not re.fullmatch('[A-Za-z0-9_.-]{3,32}',name) or not 12<=len(pw)<=128:return denial('请检查用户名与密码长度')
   if email and (len(email)>254 or not re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+',email)):return denial('请检查邮箱格式')
   with svc._write_tx() as c:
    result=c.execute('UPDATE invites SET used=? WHERE code=? AND used IS NULL',(int(time.time()),digest(str(body.get('invite','')).strip())))
    if not result.rowcount:return denial('邀请码无效或已使用')
    if email:c.execute('INSERT INTO emails VALUES(?,?)',(email,name))
    svc._insert_user(c,_validate_username(name),_validate_password(pw),'registered',int(time.time()))
  if action=='guest':session=svc.issue_anonymous_session()
  else:
   if '@' in name:
    with svc._read_conn() as c:
     row=c.execute('SELECT name FROM emails WHERE email=?',(name.lower(),)).fetchone()
    name=row[0] if row else '@'
   session=svc.login(name,pw)
 except (Account18Error,sqlite3.IntegrityError):
  return denial('注册未完成，请检查用户名或邮箱是否已使用' if action=='register' else '账号或密码不正确')
 if token:svc.logout(token)
 res=JSONResponse({'ok':True})
 res.set_cookie(cookie,session.token,httponly=True,secure=origin.startswith('https://'),samesite='lax',max_age=28800,path='/v3/')
 return res
@app.post('/workspace')
def save(r:Request,body:dict):
 user=principal(r)
 if not user.user_id or r.headers.get('x-workspace')!=nonce(r):return denial('会话已变更',403)
 key=body.get('key');val=body.get('value')
 if not isinstance(key,str) or not re.fullmatch(r'(?:hj3|hj|hengjian|campus)[.:\w-]{1,100}',key):return denial()
 if val is not None and (not isinstance(val,str) or len(val)>500000):return denial('超出容量')
 with svc._write_tx() as c:
  if val is None:c.execute('DELETE FROM workspace WHERE owner=? AND k=?',(user.user_id,key))
  else:
   size,n=c.execute('SELECT coalesce(sum(length(v)),0),count(*) FROM workspace WHERE owner=? AND k<>?',(user.user_id,key)).fetchone()
   if size+len(val)>3000000 or n>=250:return denial('超出容量')
   c.execute('INSERT OR REPLACE INTO workspace VALUES(?,?,?)',(user.user_id,key,val))
 return {'ok':True}
from pdf_aliases import install_pdf_routes
install_pdf_routes(app,svc,origin)

from cloud_study import install_cloud_study
install_cloud_study(app,svc,origin)
from insight_service import install_insight
install_insight(app,svc,origin)
from multi_scope import install_selection_guard
install_selection_guard(app,svc,origin)
from multi_study import install_multi_study
install_multi_study(app,svc,origin)
from legacy_read import install_legacy_read
install_legacy_read(app,svc,origin)
# Mark which public catalogue rows have an authorized PDF, so the UI can avoid dead reader links.
def _annotate_public_readability():
 manifest=getattr(app.state,"public_manifest",{}) or {}
 by_name={str(row.get("filename")):row for row in manifest.values() if isinstance(row,dict) and row.get("filename")}
 for key,field in [("/papers/files","files"),("/papers/library","papers"),("/reader/papers","papers")]:
  for row in (data.get(key) or {}).get(field) or []:
   if not isinstance(row,dict): continue
   filename=str(row.get("filename") or "")
   match=by_name.get(filename)
   row["readable"]=bool(match)
   if match:
    try: row["size"]=int(Path(match["path"]).stat().st_size)
    except (OSError,KeyError,TypeError,ValueError): pass
_annotate_public_readability()
from legacy_reader import install_legacy_reader
legacy_reader_ext=install_legacy_reader(app,svc,origin)
from legacy_graph import install_legacy_graph
install_legacy_graph(app,svc,origin,data)
from legacy_translate import install_legacy_translate
studio_model=install_legacy_translate(app,svc,origin,legacy_reader_ext['resolve_request'])
from writing_service import install_writing
install_writing(app,principal,nonce,data,studio_model)
from legacy_settings import install_legacy_settings
install_legacy_settings(app,svc,origin)
from v3_recommend import build_recommendations,library_rows as recommendation_library_rows
from legacy_discover import install_legacy_discover
discover_ext=install_legacy_discover(app,svc,origin,data,build_recommendations,recommendation_library_rows)
@app.get('/recommend22/bootstrap')
def recommendation_bootstrap(r:Request):
 user=principal(r)
 if not (user.user_id or user.is_anonymous_session):return denial('请登录',401)
 original=dict(data.get('/recommend22/bootstrap',{}))
 rec=build_recommendations(data)
 discover_ext['decorate'](rec,discover_ext['owner_for'](r))
 original['recommendations']=rec
 original.update(discover_ext['bootstrap_extras'](discover_ext['owner_for'](r)))
 original['papers']=data['/papers/files']['files']
 return original
from provincial import install_discovery
install_discovery(app,principal,nonce,discover_ext)
@app.get('/{path:path}')
def serve(path:str,r:Request):
 p='/'+path
 if p=='/favicon.ico':return Response(status_code=204)
 if p.startswith('/ui/assets/hengjian/') and p in assets:return Response(assets[p],media_type=mimetypes.guess_type(path)[0])
 user=principal(r)
 valid=user.user_id or user.is_anonymous_session
 if not path:return RedirectResponse('/v3/ui/index.html') if valid else HTMLResponse((root/'login.html').read_text('utf8'))
 if not valid:return RedirectResponse('/v3/') if path.endswith('.html') else denial('请登录',401)
 if p=='/me':return {'name':user.username,'guest':user.is_guest,'session':nonce(r)}
 if p in assets:
  content=assets[p]
  if p.endswith('.html'):
   with svc._read_conn() as c:
    values=dict(c.execute('SELECT k,v FROM workspace WHERE owner=?',(user.user_id,)).fetchall())
   state=json.dumps(dict(seed={k:data[k] for k in ("/graph","/papers/files","/papers/library","/reader/papers")},values=values,name=user.username,guest=user.is_guest,session=nonce(r))).replace('<',r'\u003c')
   injection='<script>window.hjLogin='+state+';'+assets['/ui/account-v3.js'].decode()+'</script>'
   content=re.sub(r'(?i)(<!doctype html>)',lambda m:m[0]+injection,content.decode('utf8'),count=1).encode()
  return Response(content,media_type={'.js':'application/javascript','.css':'text/css'}.get(Path(path).suffix,mimetypes.guess_type(path)[0]))
 if p=='/graph/survey' and r.query_params.get('filenames'):return {'ready':False,'detail':'仅开放全库统计'}
 if p in data:return JSONResponse(data[p])
 return JSONResponse({'error':'此功能尚未启用','enabled':False},status_code=501)



@app.post('/recommend22/recommendations')
def recommend(r:Request,body:dict):
 user=principal(r)
 if not (user.user_id or user.is_anonymous_session):return denial('请登录',401)
 ids=body.get('paper_ids') or []
 request_ai=body.get('request_ai') is True
 if request_ai and (not user.user_id or user.is_guest or r.headers.get('x-workspace')!=nonce(r)):return denial('请登录后重试',403)
 from recommendation_ai import reasoner
 injector=reasoner(user.user_id,str(body.get('query') or '')[:180]) if request_ai else None
 try:
  result=build_recommendations(data,seed=str(ids[0]) if ids else '',query=str(body.get('query') or '')[:180],limit=min(int(body.get('limit',12)),38),batch=int(body.get('batch',0)),request_ai=request_ai,ai_reasoner=injector,owner_key=str(user.user_id or 'guest'))
  discover_ext['decorate'](result,discover_ext['owner_for'](r),str(body.get('project_id') or ''))
  return result
 except (ValueError,TypeError,KeyError,OverflowError):return denial('请重新选择论文')

@app.post('/{path:path}')
def disabled_post(path:str,r:Request):
 if not (principal(r).user_id or principal(r).is_anonymous_session):return denial('请登录',401)
 return JSONResponse({'error':'此功能尚未启用','enabled':False},status_code=501)
