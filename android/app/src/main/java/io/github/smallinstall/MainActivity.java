package io.github.smallinstall;

import android.app.*;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.view.*;
import android.widget.*;
import org.json.*;
import java.io.File;
import java.util.concurrent.*;

public final class MainActivity extends Activity {
    private final ExecutorService io=Executors.newSingleThreadExecutor();
    private JSONArray profiles;
    private LinearLayout list;
    private int selected, epoch;
    private boolean downloading, foreground;
    private File pending;

    private int dp(int v){return Math.round(v*getResources().getDisplayMetrics().density);}
    private void note(String text){Toast.makeText(this,text,Toast.LENGTH_LONG).show();}
    private LinearLayout stack(){
        LinearLayout l=new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }
    private TextView text(LinearLayout where,String label,int size,boolean bold){
        TextView t=new TextView(this);
        t.setText(label);t.setTextSize(size);
        t.setTextColor(bold?0xff122e32:0xff486669);
        if(bold)t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0,dp(5),0,dp(5));where.addView(t);
        return t;
    }
    private Button action(LinearLayout where,String title,Runnable task){
        Button b=new Button(this);
        b.setAllCaps(false);b.setText(title);b.setTextSize(14);b.setTextColor(0xff00655c);
        b.setBackgroundResource(android.R.drawable.list_selector_background);
        b.setOnClickListener(v->task.run());where.addView(b,-2,dp(48));return b;
    }
    private LinearLayout row(){
        LinearLayout line=new LinearLayout(this);line.setGravity(Gravity.CENTER_VERTICAL);
        list.addView(line,-1,-2);return line;
    }
    @Override protected void onCreate(Bundle state){
        super.onCreate(state);
        ScrollView scroll=new ScrollView(this);list=stack();
        list.setPadding(dp(20),dp(26),dp(20),dp(24));scroll.addView(list);
        scroll.setBackgroundColor(0xfff2f7f6);setContentView(scroll);
        try{
            profiles=Accounts.load(this);
            selected=getPreferences(0).getInt("selected",0);
            if(selected>=profiles.length())selected=0;
        }catch(Exception e){text(list,"无法读取本机密钥，请检查设备解锁状态并重试。",16,true);}
    }
    @Override protected void onResume(){
        super.onResume();foreground=true;
        if(pending!=null){
            File apk=pending;pending=null;
            if(getPackageManager().canRequestPackageInstalls())install(apk);
            else note("需要允许此来源安装应用");
        }
        if(profiles!=null&&!downloading)render();
    }
    @Override protected void onPause(){foreground=false;super.onPause();}
    @Override protected void onDestroy(){epoch++;io.shutdownNow();super.onDestroy();}

    private void render(){
        int generation=++epoch;
        list.removeAllViews();
        LinearLayout header=row();
        text(header,"SmallInstall",26,true).setLayoutParams(new LinearLayout.LayoutParams(0,-2,1));
        action(header,"＋ 加入",()->{if(!downloading)join();});
        if(profiles.length()==0){
            text(list,"连接你的应用空间",21,true);
            text(list,"向管理员索取服务地址和只读密钥。可随时切换空间，进入时自动检查更新。",16,false);
            return;
        }
        JSONObject profile=profiles.optJSONObject(selected);
        text(list,profile.optString("name"),21,true);
        text(list,profile.optString("origin"),14,false);
        LinearLayout bar=row();
        action(bar,"切换空间",()->{if(!downloading)choose();});
        action(bar,"检查更新",()->{if(!downloading)render();});
        action(bar,"移除",()->{if(!downloading)remove();});
        TextView status=text(list,"正在检查更新…",14,false);
        io.execute(()->{
            try{
                Client client=new Client(profile.optString("origin"),profile.optString("key"));
                JSONObject catalog=client.catalog();
                if(!catalog.getString("space").equals(profile.getString("space")))throw new SecurityException();
                JSONArray apps=catalog.getJSONArray("apps");
                runOnUiThread(()->{
                    if(generation!=epoch)return;
                    status.setText(apps.length()==0?"还没有发布应用":"共 "+apps.length()+" 个应用");
                    for(int i=0;i<apps.length();i++){
                        JSONObject item=apps.optJSONObject(i);
                        if(item!=null && item.optJSONObject("release")!=null)
                            card(item.optJSONObject("release"),client,profile.optString("space"));
                    }
                });
            }catch(Exception e){runOnUiThread(()->{if(generation==epoch)status.setText("无法刷新，请检查网络或更换已失效的密钥。");});}
        });
    }

    private void card(JSONObject release,Client client,String space){
        String pkg=release.optString("package");
        long installed=0;
        try{installed=getPackageManager().getPackageInfo(pkg,0).getLongVersionCode();}
        catch(PackageManager.NameNotFoundException ignored){}
        LinearLayout line=row(),labels=stack();
        GradientDrawable surface=new GradientDrawable();
        surface.setColor(0xffffffff);surface.setCornerRadius(dp(16));line.setBackground(surface);
        line.setPadding(dp(16),dp(10),dp(8),dp(10));
        ((LinearLayout.LayoutParams)line.getLayoutParams()).topMargin=dp(10);
        line.addView(labels,new LinearLayout.LayoutParams(0,-2,1));
        text(labels,release.optString("app"),17,true);
        text(labels,pkg+" · "+release.optString("version"),13,false);
        boolean current=installed>=release.optLong("versionCode");
        Button b=action(line,current?"已最新":installed>0?"更新":"下载",()->{});
        b.setEnabled(!current);
        b.setOnClickListener(v->{
            if(downloading){note("请等待当前下载完成");return;}
            downloading=true;b.setEnabled(false);b.setText("连接中");
            io.execute(()->{
                try{
                    File apk=Client.fetchLocked(client,this,space,release,p->runOnUiThread(()->b.setText(java.text.NumberFormat.getPercentInstance().format(p/100.0))));
                    runOnUiThread(()->{
                        downloading=false;
                        if(isDestroyed()||isFinishing())return;
                        b.setText("安装");b.setEnabled(true);
                        b.setOnClickListener(x->install(apk));
                        if(foreground)install(apk);else pending=apk;
                    });
                }catch(Exception e){
                    runOnUiThread(()->{
                        downloading=false;b.setEnabled(true);b.setText("重试");
                        if(!isDestroyed())note(e instanceof SecurityException?"包名、版本或签名校验未通过":"下载未完成，请重试或刷新目录");
                    });
                }
            });
        });
    }
    private void install(File apk){
        try{
            if(!getPackageManager().canRequestPackageInstalls()){
                pending=apk;
                startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+getPackageName())));
                return;
            }
            Uri uri=Uri.parse("content://"+getPackageName()+".apk/"+apk.getName());
            startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(uri,"application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
        }catch(Exception e){pending=null;note("无法启动系统安装器");}
    }
    private void choose(){
        String[] names=new String[profiles.length()];
        for(int i=0;i<names.length;i++){
            JSONObject p=profiles.optJSONObject(i);names[i]=p.optString("name")+"\n"+p.optString("origin");
        }
        new AlertDialog.Builder(this).setTitle("切换空间").setItems(names,(d,i)->select(i)).show();
    }
    private void select(int i){
        selected=i;getPreferences(0).edit().putInt("selected",i).apply();render();
    }
    private void save(JSONObject added){
        JSONArray next=new JSONArray();
        for(int i=0;i<profiles.length();i++){
            JSONObject old=profiles.optJSONObject(i);
            if(added==null ? i==selected :
                added.optString("origin").equals(old.optString("origin")) &&
                added.optString("space").equals(old.optString("space")))continue;
            next.put(old);
        }
        if(added!=null)next.put(added);
        try{Accounts.save(this,next);profiles=next;select(Math.max(0,next.length()-1));}
        catch(Exception e){note("保存失败，请检查设备密钥库");}
    }
    private void remove(){
        new AlertDialog.Builder(this).setTitle("从本机移除此空间？").setMessage("已安装的应用不会被删除。服务端密钥请在管理后台撤销。")
                .setNegativeButton("取消",null).setPositiveButton("移除",(d,w)->save(null)).show();
    }
    private void join(){
        LinearLayout form=stack();form.setPadding(dp(22),dp(8),dp(22),0);
        EditText url=new EditText(this),key=new EditText(this);
        url.setHint("https://apps.example.org");key.setHint("只读密钥（read）");
        url.setSingleLine();key.setSingleLine();key.setInputType(android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        key.setSaveEnabled(false);key.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        form.addView(url);form.addView(key);
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("加入空间").setView(form)
                .setNegativeButton("取消",null).setPositiveButton("验证并加入",null).show();
        Button ok=dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        ok.setOnClickListener(v->{
            String origin=url.getText().toString().trim().replaceFirst("/$","");
            String token=key.getText().toString().trim();
            ok.setEnabled(false);
            io.execute(()->{
                try{
                    JSONObject catalog=new Client(origin,token).catalog();
                    JSONObject p=new JSONObject().put("origin",origin).put("key",token)
                            .put("space",catalog.getString("space")).put("name",catalog.getString("name"));
                    runOnUiThread(()->{if(dialog.isShowing()&&!isDestroyed()){dialog.dismiss();save(p);}});
                }catch(Exception e){
                    runOnUiThread(()->{if(dialog.isShowing()){ok.setEnabled(true);key.setError("请检查 HTTPS 地址和只读密钥");}});
                }
            });
        });
    }
}
