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
            text(list,"输入服务器地址，查找可加入的空间。",16,false);
            action(list,"查找空间",this::join);
            return;
        }
        JSONObject profile=profiles.optJSONObject(selected);
        text(list,profile.optString("name"),21,true);
        text(list,profile.optString("origin"),14,false);
        LinearLayout bar=row();
        action(bar,"切换空间",()->{if(!downloading)choose();});
        action(bar,"检查更新",()->{if(!downloading)render();});
        action(bar,"移除",()->{if(!downloading)remove();});
        if(profile.optString("key").isEmpty())action(list,"加入此服务器的私有空间",()->{if(!downloading)joinPrivate(profile.optString("origin"));});
        TextView status=text(list,"正在检查更新…",14,false);
        io.execute(()->{
            try{
                Client client=new Client(profile.optString("origin"),profile.optString("key"),profile.optBoolean("member")?profile.optString("space"):"");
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
            }catch(Exception e){runOnUiThread(()->{if(generation==epoch)status.setText("无法刷新，请检查网络或重新加入空间。");});}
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
        new AlertDialog.Builder(this).setTitle("从本机移除此空间？").setMessage("已安装的应用不会被删除。如需撤销授权，请联系空间管理员。")
                .setNegativeButton("取消",null).setPositiveButton("移除",(d,w)->save(null)).show();
    }
    private EditText input(LinearLayout form,String hint,int type){
        EditText field=new EditText(this);
        field.setSingleLine();field.setInputType(type);field.setHint(hint);
        field.setSaveEnabled(false);field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        form.addView(field);return field;
    }
    private void join(){
        LinearLayout form=stack();form.setPadding(dp(22),dp(8),dp(22),0);
        EditText address=input(form,"https://apps.example.org",android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_VARIATION_URI);
        if(profiles.length()>0)address.setText(profiles.optJSONObject(selected).optString("origin"));
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("服务器地址").setView(form)
                .setNegativeButton("取消",null).setPositiveButton("查找空间",null).show();
        Button find=dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        find.setOnClickListener(v->{
            String origin=address.getText().toString().trim().replaceFirst("/$","");
            address.setEnabled(false);find.setEnabled(false);
            io.execute(()->{
                try{
                    JSONObject info=new Client(origin,"","").request("/discover",null);
                    if(info.getInt("protocol")!=1)throw new IllegalArgumentException();
                    JSONArray options=info.getJSONArray("spaces");
                    runOnUiThread(()->{
                        if(isDestroyed()||!dialog.isShowing())return;
                        dialog.dismiss();
                        browse(origin,options,info.optBoolean("sms"));
                    });
                }catch(Exception e){
                    runOnUiThread(()->{if(dialog.isShowing()){
                        address.setEnabled(true);find.setEnabled(true);address.setError("请检查 HTTPS 地址及服务版本");
                    }});
                }
            });
        });
    }

    private void joinPrivate(String origin){
        io.execute(()->{
            try{
                boolean sms=new Client(origin,"","").request("/discover",null).optBoolean("sms");
                runOnUiThread(()->{if(!isDestroyed()&&foreground)access(origin,"",sms);});
            }catch(Exception e){runOnUiThread(()->note("无法连接服务器"));}
        });
    }
    private void browse(String origin,JSONArray options,boolean sms){
        if(options.length()==1 && "public".equals(options.optJSONObject(0).optString("mode"))){
            accept(origin,options.optJSONObject(0));return;
        }
        LinearLayout form=stack();form.setPadding(dp(22),dp(6),dp(22),0);
        text(form,origin,14,false);
        EditText search=options.length()>1?input(form,"搜索空间名称",1):null;
        LinearLayout results=stack();form.addView(results);
        if(options.length()==0)text(form,"没有可公开浏览的空间，请使用管理员的邀请。",15,false);
        ScrollView scroll=new ScrollView(this);scroll.addView(form);
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("选择空间").setView(scroll)
                .setNegativeButton("返回",null).create();
        for(int i=0;i<options.length();i++){
            JSONObject item=options.optJSONObject(i);
            if(item==null)continue;
            boolean open="public".equals(item.optString("mode"));
            action(results,item.optString("name")+(open?"  ·  进入":"  ·  需授权"),()->{
                dialog.dismiss();
                if(open)accept(origin,item);
                else access(origin,item.optString("id"),sms);
            });
        }
        if(search!=null)search.addTextChangedListener(new android.text.TextWatcher(){
            public void beforeTextChanged(CharSequence s,int start,int count,int after){}
            public void afterTextChanged(android.text.Editable e){}
            public void onTextChanged(CharSequence s,int start,int before,int count){
                for(int i=0;i<results.getChildCount();i++){
                    Button b=(Button)results.getChildAt(i);
                    b.setVisibility(b.getText().toString().toLowerCase(java.util.Locale.ROOT).contains(s.toString().trim().toLowerCase(java.util.Locale.ROOT))?View.VISIBLE:View.GONE);
                }
            }
        });
        action(form,sms?"成员邀请码 / 手机号登录":"使用成员邀请码",()->{dialog.dismiss();access(origin,"",sms);});
        dialog.show();
    }

    private void accept(String origin,JSONObject item){
        try{
            String id=item.getString("id"),token=item.optString("token");
            new Client(origin,token,id);
            if(id.isEmpty())throw new IllegalArgumentException();
            save(new JSONObject().put("origin",origin).put("space",id).put("name",item.getString("name"))
                .put("member",true).put("key",token));
        }catch(Exception e){note("空间信息不完整，请联系管理员");}
    }

    private void access(String origin,String id,boolean sms){
        LinearLayout form=stack();form.setPadding(dp(22),dp(8),dp(22),0);
        text(form,origin,14,false);
        EditText invite=input(form,"成员邀请码",android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
        Button redeem=action(form,"凭邀请加入",()->{});
        ScrollView scroll=new ScrollView(this);scroll.addView(form);
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("加入私有空间").setView(scroll).setNegativeButton("返回",null).show();
        redeem.setOnClickListener(v->{
            String code=invite.getText().toString().trim();
            if(!code.matches("[A-Za-z0-9_-]{22}")){invite.setError("请输入空间管理员发来的成员邀请码");return;}
            authorize(dialog,form,origin,id,"/join",code,"");
        });
        if(!sms)return;
        text(form,"或用已授权手机号查找空间",15,true);
        EditText phone=input(form,"手机号",android.text.InputType.TYPE_CLASS_PHONE);
        Button send=action(form,"获取验证码",()->{});
        EditText otp=input(form,"短信验证码",android.text.InputType.TYPE_CLASS_NUMBER);
        send.setOnClickListener(v->authorize(dialog,form,origin,id,"/member/send",phone.getText().toString().trim(),""));
        action(form,"验证并查找",()->authorize(dialog,form,origin,id,"/member/verify",phone.getText().toString().trim(),otp.getText().toString()));
    }

    private void authorize(AlertDialog dialog,LinearLayout form,String origin,String id,String path,String value,String code){
        boolean join=path.equals("/join"),send=path.endsWith("/send");
        if(!join&&(!value.matches("1[3-9][0-9]{9}")||(!send&&!code.matches("[0-9]{6}")))){
            note("请检查手机号和验证码");return;
        }
        for(int i=0;i<form.getChildCount();i++)form.getChildAt(i).setEnabled(false);
        dialog.setCancelable(false);dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(false);
        io.execute(()->{
            try{
                JSONObject body=new JSONObject().put(join?"invite":"phone",value);
                if(join)body.put("space",id);
                else if(!send)body.put("code",code);
                JSONObject reply=new Client(origin,"","").request(path,body);
                JSONArray grants=send?null:reply.getJSONArray("spaces");
                runOnUiThread(()->{
                    if(!dialog.isShowing()||isDestroyed())return;
                    if(send){note("验证码已发送，请在 5 分钟内输入");return;}
                    if(grants.length()==0){note("没有已授权的空间");return;}
                    dialog.dismiss();
                    if(grants.length()==1){accept(origin,grants.optJSONObject(0));return;}
                    String[] names=new String[grants.length()];
                    for(int i=0;i<names.length;i++)names[i]=grants.optJSONObject(i).optString("name");
                    new AlertDialog.Builder(this).setTitle("选择进入的空间").setItems(names,(d,i)->{
                        JSONArray next=new JSONArray();
                        java.util.Set<String> ids=new java.util.HashSet<>();
                        for(int n=0;n<grants.length();n++)ids.add(grants.optJSONObject(n).optString("id"));
                        for(int n=0;n<profiles.length();n++){
                            JSONObject p=profiles.optJSONObject(n);
                            if(!origin.equals(p.optString("origin"))||!ids.contains(p.optString("space")))next.put(p);
                        }
                        try{
                            int base=next.length();
                            for(int n=0;n<grants.length();n++){
                                JSONObject a=grants.getJSONObject(n);
                                next.put(new JSONObject().put("origin",origin).put("space",a.getString("id")).put("name",a.getString("name")).put("member",true).put("key",a.getString("token")));
                            }
                            Accounts.save(this,next);profiles=next;select(base+i);
                        }catch(Exception e){note("保存空间失败");}
                    }).show();
                });
            }catch(Exception e){
                runOnUiThread(()->note(e instanceof IllegalStateException?"请稍后再试":e instanceof SecurityException?"邀请码、手机号授权或验证码无效":"连接失败，请检查网络"));
            }finally{
                runOnUiThread(()->{
                    if(!dialog.isShowing())return;
                    for(int i=0;i<form.getChildCount();i++)form.getChildAt(i).setEnabled(true);
                    dialog.setCancelable(true);dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(true);
                });
            }
        });
    }
}
