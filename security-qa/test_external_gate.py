import unittest
from unittest.mock import patch
from authorize_request import reserve,reconcile
from external_gate import authorize,verify
from acknowledge_presentation import acknowledge
class Guard(unittest.TestCase):
    def setUp(self):
        self.r={"requests":{}};self.id="D2-"+"a"*32
    def test_duplicate_request(self):
        k=reserve(self.r,self.id)
        self.assertEqual(k,reserve(self.r,self.id))
        with self.assertRaises(ValueError):reserve(self.r,"D2-"+"b"*32)
    def test_unresolved(self):
        reserve(self.r,self.id)
        with self.assertRaises(ValueError):reserve(self.r,"D2-"+"b"*32)
    def test_archived_blocks_new_draw(self):
        k=reserve(self.r,self.id);self.r["requests"][k]["state"]="archived"
        with self.assertRaises(ValueError):reserve(self.r,"D2-"+"b"*32)
    def test_acknowledgement(self):
        k=reserve(self.r,self.id);self.r['requests'][k].update(state='archived',archiveBlob='fixture')
        with self.assertRaises(ValueError):acknowledge(self.r,self.id,'wrong')
        acknowledge(self.r,self.id,'fixture');reserve(self.r,'D2-'+'b'*32)
    def test_no_authorization_no_remote(self):
        with self.assertRaises(ValueError):verify({"id":self.id},{},self.r,None,lambda _:self.fail("Network should not be called"))
    def test_local_id_rejected(self):
        k=reserve(self.r,self.id)
        self.r["requests"][k]["id"]="TRACK105-local"
        with self.assertRaises(ValueError):verify({"id":"TRACK105-local","authorizationKey":k},{},self.r,None,lambda _:self.fail("Network should not be called"))
    def test_orphan_external(self):
        def fetch(path):return [{"name":self.id+".json"}] if "/requests?" in path else []
        with self.assertRaises(ValueError):reconcile(self.r,fetch)
    def test_duplicate_ids(self):
        k=reserve(self.r,self.id);self.r["requests"]["b"*64]={"id":self.id,"state":"completed"}
        with self.assertRaises(ValueError):authorize({"id":self.id,"authorizationKey":k},self.r)
if __name__=="__main__":unittest.main()
