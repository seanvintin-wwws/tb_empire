# Relic effect fit: see RESULTS.md. Needs numpy.
import json,numpy as np
D=json.load(open(__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)),'data-5v5-s86.json')));lg=lambda w,n:np.log((w+.5)/(n-w+.5))
P=[]
for i,(A,Dn,al,a,d) in enumerate(D):
  p=lg(al[1],al[0]);N=al[0]
  for s,g in (('a',a),('d',d)):
    f=[g[0][2],g[1][2],g[2][2],g[3][2],(g[4] or [0])[0]];f=[x/N for x in f]
    for j,x in enumerate(g):
      if not x or x[0]<25: continue
      v=1/(x[1]+.5)+1/(x[0]-x[1]+.5)
      P.append(dict(i=i,s=s,k=j+6,y=(lg(x[1],x[0])-p)*(1 if s=='a' else -1),w=1/(v+.05),em=5+sum(f),f7=f[1],f8=f[2],f6=f[0]))
def fit(Q,X):
  W=np.array([q['w'] for q in Q]);A=np.array([X(q) for q in Q],float);y=np.array([q['y'] for q in Q])
  M=A.T@(A*W[:,None]);c=np.linalg.solve(M,A.T@(W*y));se=np.sqrt(np.diag(np.linalg.inv(M)));r=y-A@c;return c,se,(W*r*r).sum()/W.sum()
def loo(X):
  e=w=0
  for i in range(len(D)):
    c=fit([q for q in P if q['i']!=i],X)[0]
    for q in P:
      if q['i']==i: e+=q['w']*(q['y']-np.dot(X(q),c))**2;w+=q['w']
  return e/w
M={'const':lambda q:[1],'lv':lambda q:[1,q['k']-7],'lv+Emin':lambda q:[1,q['k']-7,q['em']-7],'lv+f7':lambda q:[1,q['k']-7,q['f7']],'lv+f7+f8':lambda q:[1,q['k']-7,q['f7'],q['f8']],'lv+f8':lambda q:[1,q['k']-7,q['f8']],'floor7+Emin':lambda q:[1,max(q['k'],7)-7,q['em']-7]}
W=sum(q['w'] for q in P);print(len(P),'zero',sum(q['w']*q['y']**2 for q in P)/W,'old .16',min((sum(q['w']*(q['y']-.16*(q['k']-c))**2 for q in P)/W,c) for c in np.arange(6,9,.1)))
for n,X in M.items():
  print(n,'loo %.4f'%loo(X))
  for s in ('ad','a','d'):
    c,se,r=fit([q for q in P if q['s'] in s],X);print('   ',s,np.round(c,3),np.round(se,3),round(r,4))
