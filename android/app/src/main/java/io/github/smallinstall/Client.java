package io.github.smallinstall;

import android.content.Context;
import android.content.pm.*;
import org.json.JSONObject;
import java.io.*;
import java.net.URI;
import java.security.MessageDigest;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;

final class Client {
    private final String origin, token, space;

    Client(String origin, String token, String space) {
        URI uri = URI.create(origin);
        if (!"https".equals(uri.getScheme()) || uri.getHost()==null || uri.getRawUserInfo()!=null
                || !uri.getRawPath().matches("(/[A-Za-z0-9_-]+)*") || uri.getQuery()!=null || uri.getFragment()!=null
                || (!space.isEmpty()&&!space.matches("[a-f0-9-]{36}")) || !token.isEmpty()&&!token.matches("[A-Za-z0-9_-]{43}")) throw new IllegalArgumentException();
        this.origin=origin;
        this.token=token;this.space=space;
    }

    private HttpsURLConnection get(String path) throws Exception {
        HttpsURLConnection h=(HttpsURLConnection)URI.create(origin+path).toURL().openConnection();
        h.setInstanceFollowRedirects(false);
        h.setUseCaches(false);
        h.setConnectTimeout(15000);
        h.setReadTimeout(30000);
        if(!space.isEmpty())h.setRequestProperty("X-Space",space);
        if(!token.isEmpty())h.setRequestProperty("Authorization","Bearer "+token);
        h.setRequestProperty("Accept-Encoding","identity");
        return h;
    }

    JSONObject catalog() throws Exception {
        JSONObject c=request(space.isEmpty()?"/catalog":"/client/catalog",null);
        if(!"read".equals(c.getString("scope"))) throw new SecurityException();
        c.getJSONArray("apps");
        return c;
    }

    JSONObject request(String path,JSONObject body) throws Exception {
        HttpsURLConnection h=get(path);
        try {
            if(body!=null){
                h.setDoOutput(true);
                h.setRequestMethod("POST");
                h.setRequestProperty("Content-Type","application/json");
                try(OutputStream out=h.getOutputStream()){out.write(body.toString().getBytes(StandardCharsets.UTF_8));}
            }
            int status=h.getResponseCode();
            if(status==429)throw new IllegalStateException();
            if(status==401||status==403)throw new SecurityException();
            if(status!=200)throw new IOException();
            try(InputStream in=h.getInputStream(); ByteArrayOutputStream data=new ByteArrayOutputStream()){
                byte[] buf=new byte[8192];
                for(int n;(n=in.read(buf))!=-1;){
                    if(data.size()+n>2097152) throw new IOException();
                    data.write(buf,0,n);
                }
                return new JSONObject(data.toString("UTF-8"));
            }
        } finally {h.disconnect();}
    }

    private static String hex(byte[] bytes){
        StringBuilder out=new StringBuilder();
        for(byte b:bytes)out.append(String.format(java.util.Locale.ROOT,"%02x",b&255));
        return out.toString();
    }

    static synchronized File fetchLocked(Client client,Context context,String space,JSONObject release,java.util.function.IntConsumer progress) throws Exception {
        return client.fetch(context,space,release,progress);
    }

    private File fetch(Context context,String space,JSONObject release,java.util.function.IntConsumer progress) throws Exception {
        String app=release.getString("app"),sha=release.getString("sha256");
        long total=release.getLong("bytes");
        if(!app.matches("[a-z][a-z0-9-]{0,63}") || !sha.matches("[0-9a-f]{64}") || total<4 || total>536870912L)
            throw new IOException();
        MessageDigest digest=MessageDigest.getInstance("SHA-256");
        String id=hex(digest.digest((origin+"|"+space+"|"+app+"|"+sha).getBytes(StandardCharsets.UTF_8)));
        File part=new File(context.getCacheDir(),id+".pending.apk"),apk=new File(context.getCacheDir(),id+".apk");
        long offset=part.length();
        if(offset>=total){part.delete();offset=0;}
        HttpsURLConnection h=get((this.space.isEmpty()?"/download/":"/client/download/")+app+"?sha256="+sha);
        try{
            if(offset>0)h.setRequestProperty("Range","bytes="+offset+"-");
            if(h.getResponseCode()!=(offset==0?200:206) || h.getContentLengthLong()!=total-offset)
                throw new IOException();
            if(offset>0 && !("bytes "+offset+"-"+(total-1)+"/"+total).equals(h.getHeaderField("Content-Range")))
                throw new IOException();
            try(InputStream in=h.getInputStream();FileOutputStream out=new FileOutputStream(part,offset>0)){
                byte[] buf=new byte[65536];
                int last=-1;
                for(int n;(n=in.read(buf))!=-1;){
                    if(Thread.currentThread().isInterrupted() || (offset+=n)>total)throw new IOException();
                    out.write(buf,0,n);
                    int percent=(int)(offset*100/total);
                    if(percent!=last)progress.accept(last=percent);
                }
            }
        } finally {h.disconnect();}
        if(part.length()!=total)throw new IOException();
        try(InputStream in=new FileInputStream(part)){
            byte[] buf=new byte[65536];
            for(int n;(n=in.read(buf))!=-1;)digest.update(buf,0,n);
        }
        if(!sha.equals(hex(digest.digest()))){part.delete();throw new SecurityException();}
        PackageManager pm=context.getPackageManager();
        PackageInfo info=pm.getPackageArchiveInfo(part.getPath(),PackageManager.GET_SIGNING_CERTIFICATES);
        if(info==null || !release.getString("package").equals(info.packageName)
                || !release.getString("version").equals(info.versionName)
                || release.getLong("versionCode")!=info.getLongVersionCode()
                || !signer(info,release,digest))throw new SecurityException();
        try{
            PackageInfo local=pm.getPackageInfo(info.packageName,PackageManager.GET_SIGNING_CERTIFICATES);
            if(!signer(local,release,digest)||local.getLongVersionCode()>=info.getLongVersionCode())
                throw new SecurityException();
        }catch(PackageManager.NameNotFoundException ignored){}
        if(!part.renameTo(apk))throw new IOException();
        return apk;
    }

    private boolean signer(PackageInfo info,JSONObject release,MessageDigest digest)throws Exception {
        if(info.signingInfo==null)return false;
        Signature[] certs=info.signingInfo.getApkContentsSigners();
        return certs!=null && certs.length==1 &&
                hex(digest.digest(certs[0].toByteArray())).equals(release.getString("certSha256"));
    }
}
