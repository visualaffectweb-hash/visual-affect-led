// ============================================================
// auth.js — Login, register, session, roles
// ============================================================

import { supabase, logActivity } from './supabase.js';

// ============================================================
// SESSION STATE
// ============================================================

let currentUser = null;    // Supabase auth user
let currentProfile = null; // Our profiles table row

export function getUser() { return currentUser; }
export function getProfile() { return currentProfile; }
export function getRole() { return currentProfile?.role || null; }
export function isAdmin() { return getRole() === 'admin'; }
export function isManager() { return getRole() === 'manager'; }
export function isTechnician() { return getRole() === 'technician'; }
export function canEditInventory() { return ['admin', 'manager'].includes(getRole()); }
export function canCreateProposals() { return ['admin', 'manager'].includes(getRole()); }
export function canApproveInvoices() { return getRole() === 'admin'; }
export function canViewAllProjects() { return getRole() === 'admin'; }
export function canManageUsers() { return getRole() === 'admin'; }

// ============================================================
// INITIALIZE — Call on app load
// ============================================================

let authSubscription = null;
let authEpoch=0;
async function acceptSession(user,epoch=++authEpoch) {
  currentUser=user||null;currentProfile=null;
  if(!user)return false;
  const {data,error}=await supabase.from('profiles').select('*').eq('id',user.id).single();
  if(epoch!==authEpoch || currentUser?.id!==user.id)return false;
  if(error || !data || data.id!==user.id || data.is_active!==true || !['admin','manager','technician'].includes(data.role)) {
    currentUser=null;currentProfile=null;return false;
  }
  currentProfile=data;document.dispatchEvent(new CustomEvent('va:profile-loaded',{detail:data}));return true;
}
export async function initAuth() {
  // Register before reading the session; never omit sign-out handling for a
  // returning user. Defer async profile queries outside the auth callback lock.
  if(!authSubscription)authSubscription=supabase.auth.onAuthStateChange((event,session)=>{
    if(event==='SIGNED_OUT'){authEpoch++;currentUser=null;currentProfile=null;document.dispatchEvent(new CustomEvent('va:signed-out'));}
    else if(event==='SIGNED_IN'){const epoch=++authEpoch;setTimeout(async()=>{
      if(epoch!==authEpoch)return;
      // Supabase repeats SIGNED_IN on tab focus. Recheck access without
      // replacing an open proposal or losing an in-progress form.
      const previous=currentProfile;
      try {
        if(await acceptSession(session?.user,epoch)){
          if(previous?.id!==currentProfile.id || previous.role!==currentProfile.role)
            document.dispatchEvent(new CustomEvent('va:signed-in',{detail:{user:currentUser,profile:currentProfile}}));
          return;
        }
      } catch { /* Handle a failed profile refresh like a revoked session. */ }
      if(epoch===authEpoch){
        currentUser=null;currentProfile=null;
        document.dispatchEvent(new CustomEvent('va:signed-out'));
      }
    },0);}
  });
  try {
    const {data,error}=await supabase.auth.getSession();
    if(error || !(await acceptSession(data?.session?.user)))return false;
    return true;
  } catch { currentUser=null;currentProfile=null;return false; }
}
export async function login(email,password) {
  email=String(email||'').trim();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return {error:{message:'Enter your email address. Username sign-in is not supported.'}};
  try {
    const {data,error}=await supabase.auth.signInWithPassword({email,password});
    if(error)return {error};
    if(!(await acceptSession(data?.user))){await supabase.auth.signOut();return {error:{message:'Your account is pending approval, inactive, or its profile could not be loaded. Contact your administrator.'}};}
    try { await logActivity('auth',data.user.id,'login'); } catch { /* Login does not depend on telemetry. */ }
    return {user:currentUser,profile:currentProfile};
  } catch { currentUser=null;currentProfile=null;return {error:{message:'Sign-in could not be confirmed. Please try again.'}}; }
}

// ============================================================
// REGISTER (creates user + profile, role always = technician)
// ============================================================

export async function register({ firstName, lastName, email, phone, password }) {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        first_name: firstName,
        last_name: lastName,phone,
        role: 'technician', // always — no self-promotion
      },
    },
  });

  if (error) {
    console.error('[Auth] Register error:', error);
    return { error };
  }

  // Profile is auto-created by the DB trigger
  // Update phone separately since trigger doesn't handle it
  if (data.user) {
    await supabase
      .from('profiles')
      .update({ phone, first_name: firstName, last_name: lastName })
      .eq('id', data.user.id);

    await logActivity('auth', data.user.id, 'register');
  }

  await supabase.auth.signOut();currentUser=null;currentProfile=null;
  return { user: data.user, pendingApproval:true };
}

// ============================================================
// LOGOUT
// ============================================================

export async function logout() {
  if (currentUser) {
    await logActivity('auth', currentUser.id, 'logout');
  }
  await supabase.auth.signOut();
  currentUser = null;
  currentProfile = null;
}

// ============================================================
// UPDATE PROFILE
// ============================================================

export async function updateProfile(updates) {
  if (!currentUser) return { error: { message: 'Not logged in.' } };

  const { data, error } = await supabase
    .from('profiles')
    .update(updates)
    .eq('id', currentUser.id)
    .select()
    .single();

  if (error) {
    console.error('[Auth] Profile update error:', error);
    return { error };
  }

  currentProfile = data;
  return { profile: data };
}

// ============================================================
// ADMIN: GET ALL USERS
// ============================================================

export async function getAllUsers() {
  if (!isAdmin()) return { error: { message: 'Admin only.' }, data: [] };

  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .order('created_at', { ascending: true });

  return { data: data || [], error };
}

// ============================================================
// ADMIN: UPDATE USER ROLE
// ============================================================

export async function setUserRole(userId, role) {
  if (!isAdmin()) return { error: { message: 'Admin only.' } };

  // Prevent removing your own admin
  if (userId === currentUser?.id && role !== 'admin') {
    return { error: { message: 'You cannot remove your own admin role.' } };
  }

  const { data, error } = await supabase
    .from('profiles')
    .update({ role })
    .eq('id', userId)
    .select()
    .single();

  if (!error) await logActivity('admin', userId, 'role_change', { new_role: role });
  return { data, error };
}

// ============================================================
// ADMIN: USER MANAGEMENT
// ============================================================
// NOTE: Creating or deleting Supabase auth users requires the
// service-role key and cannot be done from the browser. Admins
// manage access via deactivateUser/reactivateUser in admin.js,
// which toggles the protected is_active flag without changing the user's role.
// To fully delete an auth user, use the Supabase dashboard.
