import unittest,asyncio,json,os,tempfile
from pathlib import Path
from unittest.mock import patch
import provincial as p
from cloud_study import _extract,_event,StudyQuestion,StudyStore

class Provincial(unittest.IsolatedAsyncioTestCase):
    async def test_single(self):
        with tempfile.TemporaryDirectory() as tmp:
            store=StudyStore(Path(tmp)/'test.db')
            path=Path(os.environ.get('TEST_PDF','/opt/campus-agent/data/papers/1706.03762v7.pdf'))
            if not path.is_file():self.skipTest("TEST_PDF required")
            card=p.card_for(path)
            self.assertTrue(card)
            print(card['source'],card['method'][:130])
            self.assertTrue(p.summary(card,_extract(path)))
            for q in ['你好','主要内容讲了什么','多头注意力是怎么运作的']:
                body=StudyQuestion(document_id="a"*32,question=q)
                res=await p.single_response(body,path,True,1,[],store,_event,_extract)
                class Fake:
                    def __init__(self,*a,**kw):pass
                    async def __aenter__(self):return self
                    async def __aexit__(self,*a):pass
                    def stream(self,*a,**kw):
                        assert q.startswith('多头') and kw['json']['source']==card['source']
                        return self
                    def raise_for_status(self):pass
                    async def aiter_lines(self):
                        for r in [dict(type='answer_delta',text='测试回答'),dict(type='evidence',items=[dict(source=s,page=1,text='test') for s in ['other',card['source']]]),dict(type='done')]:
                            yield 'data: '+json.dumps(r)
                with patch.object(p.httpx,'AsyncClient',Fake):
                    s=''.join([line async for line in res.body_iterator])
                    self.assertIn('event: done',s)
                    if q.startswith('主要'): self.assertIn('event: evidence',s)
            self.assertEqual(len(store.history(1,'a'*32)[-1]['evidence']),1)
            self.assertFalse(store.history(2,'a'*32))
    def test_rank(self):
        rows=[dict(key='a',score=.4),dict(key='b',score=.3)]
        self.assertEqual(p.rerank_with_feedback(rows,{'b':'up'})[0]['key'],'b')
