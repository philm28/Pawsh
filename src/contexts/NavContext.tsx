import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Page } from '../lib/types';

type SignupRole = 'client' | 'walker';

interface NavContextType {
  page: Page;
  navigate: (p: Page) => void;
  selectedDogId: string | null;
  signupRole: SignupRole;
  setSignupRole: (r: SignupRole) => void;
  setSelectedDogId: (id: string | null) => void;
}

const NavContext = createContext<NavContextType | null>(null);

const LINKABLE: Page[] = ['request-access', 'login', 'about', 'contact', 'terms', 'privacy'];

const PATH_PAGES: Record<string, Page> = {
  '/about': 'about',
  '/contact': 'contact',
  '/terms': 'terms',
  '/privacy': 'privacy',
  '/login': 'login',
  '/signin': 'login',
  '/signup': 'request-access',
  '/request-access': 'request-access',
  '/walkers': 'request-access',
  '/apply': 'request-access',
};

function normalizePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

function readRoute(): { page: Page; signupRole: SignupRole } {
  const params = new URLSearchParams(window.location.search);
  const path = normalizePath(window.location.pathname);
  const queryPage = params.get('page') as Page | null;
  const pathPage = PATH_PAGES[path];

  let page: Page = 'landing';
  if (queryPage && LINKABLE.includes(queryPage)) page = queryPage;
  else if (pathPage) page = pathPage;

  const walkerPath = path === '/walkers' || path === '/apply';
  const signupRole: SignupRole = params.get('role') === 'walker' || walkerPath ? 'walker' : 'client';
  return { page, signupRole };
}

function urlFor(page: Page, signupRole: SignupRole): string {
  const current = new URLSearchParams(window.location.search);
  const keep = new URLSearchParams();
  for (const key of ['payment', 'membership', 'dogsitting']) {
    const value = current.get(key);
    if (value) keep.set(key, value);
  }
  const qs = keep.toString();
  const suffix = qs ? `?${qs}` : '';
  const hash = window.location.hash;

  if (page === 'landing') return `/${suffix}${hash}`;
  if (page === 'request-access') return `${signupRole === 'walker' ? '/walkers' : '/signup'}${suffix}${hash}`;
  if (page === 'login') return `/login${suffix}${hash}`;
  if (LINKABLE.includes(page)) return `/${page}${suffix}${hash}`;
  return `/${suffix}${hash}`;
}

export function NavProvider({ children }: { children: React.ReactNode }) {
  const initial = readRoute();
  const [page, setPage] = useState<Page>(initial.page);
  const [signupRole, setSignupRoleState] = useState<SignupRole>(initial.signupRole);
  const [selectedDogId, setSelectedDogId] = useState<string | null>(null);
  const signupRoleRef = useRef(signupRole);
  const pageRef = useRef(page);
  signupRoleRef.current = signupRole;
  pageRef.current = page;

  function setSignupRole(role: SignupRole) {
    signupRoleRef.current = role;
    setSignupRoleState(role);
    if (pageRef.current === 'request-access') {
      const next = urlFor('request-access', role);
      if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== next) {
        window.history.replaceState({}, '', next);
      }
    }
  }

  function navigate(p: Page) {
    setPage(p);
    pageRef.current = p;
    const next = urlFor(p, signupRoleRef.current);
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== next) {
      window.history.pushState({}, '', next);
    }
    window.scrollTo(0, 0);
  }

  useEffect(() => {
    function onPopState() {
      const route = readRoute();
      setPage(route.page);
      setSignupRoleState(route.signupRole);
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  return (
    <NavContext.Provider value={{ page, navigate, signupRole, setSignupRole, selectedDogId, setSelectedDogId }}>
      {children}
    </NavContext.Provider>
  );
}

export function useNav() {
  const ctx = useContext(NavContext);
  if (!ctx) throw new Error('useNav must be used within NavProvider');
  return ctx;
}
