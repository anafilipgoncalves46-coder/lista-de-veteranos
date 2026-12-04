const config = window.CONTACTS_CONFIG || {};
const page = document.body.dataset.page;
const avatarColors = [
  ["#f1e4df", "#842d16"],
  ["#e6e6e6", "#595959"],
  ["#f6e8e3", "#842d16"],
  ["#e8e8e8", "#666"],
  ["#efe5e1", "#5f200f"]
];

const authError = document.querySelector("#auth-error");
const authNotice = document.querySelector("#auth-notice");
const pageError = document.querySelector("#page-error");
const pageNotice = document.querySelector("#page-notice");
const accountEmail = document.querySelector("#account-email");
let supabase;
let currentUser;
let currentUserName = "";
let contacts = [];
let callers = [];
let callLogs = [];
let expandedContactIds = new Set();
let contactObservationDrafts = new Map();

function show(element, message) {
  if (!element) return;
  element.textContent = message;
  element.hidden = false;
}

function hide(element) {
  if (!element) return;
  element.textContent = "";
  element.hidden = true;
}

function showAuthError(message) {
  hide(authNotice);
  show(authError, message);
}

function showAuthNotice(message) {
  hide(authError);
  show(authNotice, message);
}

function showPageError(message) {
  hide(pageNotice);
  show(pageError, message);
}

function showPageNotice(message) {
  hide(pageError);
  show(pageNotice, message);
}

function normalize(value) {
  return value.toLocaleLowerCase("pt-PT").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function authEmailForName(name) {
  const username = normalize(name.trim().replace(/\s+/g, " "))
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "");
  if (!username || username.length > 64) return null;
  return username + "@members.invalid";
}

function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2)
    .map((part) => part.charAt(0).toLocaleUpperCase("pt-PT")).join("");
}

function validConfig() {
  return typeof config.supabaseUrl === "string" &&
    config.supabaseUrl.startsWith("https://") &&
    typeof config.supabaseAnonKey === "string" &&
    config.supabaseAnonKey.length > 20 &&
    !config.supabaseUrl.includes("YOUR-PROJECT") &&
    !config.supabaseAnonKey.includes("YOUR_SUPABASE");
}

async function initialize() {
  if (!validConfig()) {
    const message = "Para ativar o login, configure o URL e a chave pública do Supabase em supabase-config.js. Consulte SUPABASE_SETUP.md.";
    if (page === "login") showAuthError(message);
    else showPageError(message);
    document.querySelectorAll("button, input").forEach((control) => {
      control.disabled = true;
    });
    return;
  }

  try {
    const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
    supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true }
    });
  } catch (error) {
    console.error("Não foi possível carregar o cliente de autenticação.", error);
    const message = "Não foi possível ligar ao serviço de autenticação. Verifique a ligação à internet e tente novamente.";
    if (page === "login") showAuthError(message);
    else showPageError(message);
    return;
  }

  if (page === "login") {
    setupLoginPage();
    const { data, error } = await supabase.auth.getSession();
    if (error) {
      console.error("Não foi possível verificar a sessão.", error);
      showAuthError("Não foi possível verificar a sessão. Tente novamente.");
    } else if (data.session) {
      if (!data.session.user.email) {
        const { error: signOutError } = await supabase.auth.signOut();
        if (signOutError) {
          console.error("Não foi possível terminar a sessão anónima anterior.", signOutError);
          showAuthError("Termine a sessão antiga e volte a tentar.");
        }
      } else {
        await routeUser(data.session.user);
      }
    }
    return;
  }

  await protectDashboard();
}

function setupLoginPage() {
  const loginForm = document.querySelector("#login-form");

  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    hide(authError);
    hide(authNotice);
    const identifier = document.querySelector("#login-identifier").value.trim();
    const isEmail = identifier.includes("@");
    const name = isEmail ? "" : identifier.replace(/\s+/g, " ");
    const password = document.querySelector("#login-password").value;
    if (!isEmail && (!name || name.length > 60)) {
      showAuthError("Introduza um nome com, no máximo, 60 caracteres.");
      return;
    }
    const email = isEmail ? identifier : authEmailForName(name);
    if (!email) {
      showAuthError("O nome precisa de conter letras ou números para identificar a conta.");
      return;
    }

    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      showAuthError("Nome/email ou palavra-passe incorretos.");
      return;
    }
    if (!isEmail) {
      const { error: nameError } = await supabase.auth.updateUser({ data: { name } });
      if (nameError) {
        console.error("Não foi possível atualizar o nome do perfil.", nameError);
        showAuthError("A sessão foi iniciada, mas não foi possível atualizar o nome. Tente novamente.");
        return;
      }
    }
    await routeUser(data.user);
  });
}

async function getProfile(userId) {
  const { data, error } = await supabase
    .from("profiles")
    .select("id, email, name, role")
    .eq("id", userId)
    .single();
  if (error) {
    console.error("Não foi possível obter o perfil.", error);
    throw new Error("Não foi possível carregar o perfil. Confirme se a base de dados está configurada.");
  }
  if (data.role !== "admin" && data.role !== "user") {
    throw new Error("A conta não tem um perfil de acesso válido.");
  }
  return data;
}

async function routeUser(user) {
  try {
    const profile = await getProfile(user.id);
    window.location.replace(profile.role === "admin" ? "admin.html" : "user.html");
  } catch (error) {
    showAuthError(error.message);
  }
}

async function protectDashboard() {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    window.location.replace("index.html");
    return;
  }
  if (!data.user.email) {
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) console.error("Não foi possível terminar a sessão anónima anterior.", signOutError);
    window.location.replace("index.html");
    return;
  }

  currentUser = data.user;
  try {
    const profile = await getProfile(currentUser.id);
    const expectedRole = page === "admin" ? "admin" : "user";
    if (profile.role !== expectedRole) {
      window.location.replace(profile.role === "admin" ? "admin.html" : "user.html");
      return;
    }
    currentUserName = profile.name || profile.email || "Utilizador";
    const accountLabel = document.querySelector("#account-name") || accountEmail;
    accountLabel.textContent = page === "user" ? currentUserName : (profile.email || profile.name);
  } catch (error) {
    console.error("Não foi possível validar as permissões da conta.", error);
    showPageError(error.message);
    return;
  }

  document.querySelector("#sign-out").addEventListener("click", async () => {
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) {
      console.error("Não foi possível terminar a sessão.", signOutError);
      showPageError("Não foi possível terminar a sessão. Tente novamente.");
      return;
    }
    window.location.replace("index.html");
  });

  document.querySelector("#search").addEventListener("input", renderContacts);
  if (page === "admin") setupAdmin();
  const callersReady = page !== "user" || await refreshCallers();
  const historyWindowReady = page !== "user" || await refreshCallHistoryWindow();
  await refreshContacts();
  if (page === "user") {
    if (!callersReady) showPageError("Não foi possível carregar as pessoas que podem ser escolhidas como quem ligou.");
    if (!historyWindowReady) showPageError("Não foi possível atualizar o histórico para o limite de 30 dias.");
    await refreshCallHistory(true);
    window.setInterval(() => {
      renderCallActivity();
      renderTopReminders();
    }, 30_000);
    window.setInterval(async () => {
      if (await refreshCallHistoryWindow()) {
        await refreshContacts();
        await refreshCallHistory();
      }
    }, 24 * 60 * 60 * 1000);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      refreshCallHistoryWindow().then((ready) => {
        if (ready) {
          refreshContacts();
          refreshCallHistory();
        }
      });
    });
  }
}

function renderContacts() {
  const list = document.querySelector("#contact-list");
  const search = document.querySelector("#search");
  const empty = document.querySelector("#empty-state");
  const noResults = document.querySelector("#no-results");
  const query = normalize(search.value.trim());
  const filtered = contacts
    .filter((contact) => normalize(contact.name + " " + contact.phone + " " + (contact.contact_year ?? "")).includes(query))
    .sort((a, b) => {
      const yearDifference = (a.contact_year ?? Number.POSITIVE_INFINITY) - (b.contact_year ?? Number.POSITIVE_INFINITY);
      return yearDifference || a.name.localeCompare(b.name, "pt-PT");
    });

  list.replaceChildren();
  let groupYear;
  let groupList;
  filtered.forEach((contact) => {
    if (contact.contact_year !== groupYear) {
      groupYear = contact.contact_year;
      const group = document.createElement("section");
      group.className = "contact-year-group";
      const heading = document.createElement("h3");
      heading.className = "contact-year-heading";
      heading.textContent = groupYear === null ? "Ano por atribuir" : String(groupYear);
      groupList = document.createElement("div");
      groupList.className = "contact-year-list";
      group.append(heading, groupList);
      list.append(group);
    }

    const card = document.createElement("article");
    card.className = "contact-card";
    if (contact.attendance_vote === "going") card.classList.add("is-going");
    if (contact.attendance_vote === "not_going") card.classList.add("is-not-going");
    const row = document.createElement("div");
    row.className = "contact-card-row";

    const avatar = document.createElement("span");
    avatar.className = "avatar";
    avatar.textContent = initials(contact.name);
    const color = avatarColors[contact.name.charCodeAt(0) % avatarColors.length];
    avatar.style.setProperty("--avatar-bg", color[0]);
    avatar.style.setProperty("--avatar-fg", color[1]);

    const info = document.createElement("div");
    info.className = "contact-info";
    let calledMarker;
    if (page === "user") {
      calledMarker = document.createElement("div");
      calledMarker.className = "contact-called-control";
      const markerLabel = document.createElement("label");
      markerLabel.className = "contact-called-marker";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = Boolean(contact.called_by_initial);
      const selectedCaller = callers.find((caller) => caller.id === contact.called_by_person_id);
      const markLocked = Boolean(
        contact.called_by_initial &&
        contact.called_by_user_id !== currentUser.id
      );
      checkbox.disabled = markLocked || callers.length === 0;
      checkbox.setAttribute(
        "aria-label",
        contact.called_by_initial
          ? "Ligação assinalada como feita por " + (selectedCaller ? selectedCaller.name : contact.called_by_initial) + ". " +
            (markLocked ? "Não pode ser alterada por outro utilizador." : "Desmarcar " + contact.name)
          : "Assinalar que ligou a " + contact.name
      );
      const mark = document.createElement("span");
      mark.setAttribute("aria-hidden", "true");
      mark.textContent = contact.called_by_initial || "";
      markerLabel.append(checkbox, mark);

      const callerSelect = document.createElement("select");
      callerSelect.className = "contact-caller-select";
      callerSelect.hidden = !contact.called_by_initial;
      callerSelect.disabled = markLocked || callers.length === 0;
      callerSelect.setAttribute("aria-label", "Escolher quem ligou a " + contact.name);
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "Quem ligou?";
      callerSelect.append(placeholder);
      callers.forEach((caller) => {
        const option = document.createElement("option");
        option.value = caller.id;
        option.textContent = caller.name;
        callerSelect.append(option);
      });
      callerSelect.value = contact.called_by_person_id || (contact.called_by_user_id === currentUser.id ? currentUser.id : "");
      callerSelect.addEventListener("change", () => {
        if (callerSelect.value) setContactCallMark(contact, true, callerSelect.value, checkbox, callerSelect);
      });
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          callerSelect.hidden = false;
          callerSelect.value = contact.called_by_person_id || currentUser.id;
          setContactCallMark(contact, true, callerSelect.value, checkbox, callerSelect);
        } else {
          setContactCallMark(contact, false, null, checkbox, callerSelect);
        }
      });
      calledMarker.append(markerLabel, callerSelect);
    }

    const name = document.createElement(page === "user" ? "span" : "p");
    name.className = "contact-name";
    name.textContent = contact.name;
    const phone = document.createElement(page === "user" ? "span" : "p");
    phone.className = "contact-phone";
    phone.textContent = contact.phone;
    let contactActivity;
    if (page === "user") {
      const detailsToggle = document.createElement("button");
      detailsToggle.type = "button";
      detailsToggle.className = "contact-details-toggle";
      detailsToggle.setAttribute("aria-controls", "contact-activity-" + contact.id);
      detailsToggle.setAttribute("aria-expanded", String(expandedContactIds.has(contact.id)));
      detailsToggle.setAttribute("aria-label", "Mostrar detalhes do contacto " + contact.name);
      const nameRow = document.createElement("span");
      nameRow.className = "contact-name-row";
      const indicator = document.createElement("span");
      indicator.className = "contact-expand-icon";
      indicator.setAttribute("aria-hidden", "true");
      indicator.textContent = expandedContactIds.has(contact.id) ? "−" : "+";
      nameRow.append(name, indicator);
      detailsToggle.append(nameRow, phone);
      detailsToggle.addEventListener("click", () => {
        if (expandedContactIds.has(contact.id)) {
          expandedContactIds.delete(contact.id);
        } else {
          expandedContactIds.add(contact.id);
        }
        renderCallActivity();
      });
      info.append(detailsToggle);

      contactActivity = document.createElement("div");
      contactActivity.className = "contact-activity";
      contactActivity.id = "contact-activity-" + contact.id;
      contactActivity.dataset.contactId = contact.id;
    } else {
      info.append(name, phone);
    }

    const actions = document.createElement("div");
    actions.className = "contact-actions";
    const call = document.createElement(page === "user" ? "button" : "a");
    call.className = "call-button";
    if (page === "user") {
      call.type = "button";
      call.title = "Registar chamada e ligar";
      call.addEventListener("click", () => startCall(contact));
    } else {
      call.href = "tel:" + contact.phone.replace(/[^\d+]/g, "");
    }
    call.setAttribute("aria-label", "Ligar a " + contact.name);
    call.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M7.2 3.5 4.8 4.7a2 2 0 0 0-1 2.2c1.4 6.7 6.6 11.9 13.3 13.3a2 2 0 0 0 2.2-1l1.2-2.4-4.1-2.3-2 2a14 14 0 0 1-5.9-5.9l2-2-2.3-4.1Z"></path></svg>';
    actions.append(call);

    if (page === "user") {
      const message = document.createElement("a");
      message.className = "sms-button";
      message.href = "sms:" + contact.phone.replace(/[^\d+]/g, "");
      message.setAttribute("aria-label", "Enviar SMS a " + contact.name);
      message.title = "Enviar SMS";
      message.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-6.2A7.5 7.5 0 1 1 20 11.5Z"></path><path d="M8 11.5h.01M12 11.5h.01M16 11.5h.01"></path></svg>';
      actions.append(message);
    }

    if (page === "admin") {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "delete-button";
      edit.setAttribute("aria-label", "Editar " + contact.name);
      edit.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m14 5 5 5M4 20l4.3-.9L19 8.4a2.1 2.1 0 0 0-3-3L5.3 16.1 4 20Z"></path></svg>';
      edit.addEventListener("click", () => editContact(contact));

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "delete-button";
      remove.setAttribute("aria-label", "Apagar " + contact.name);
      remove.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"></path></svg>';
      remove.addEventListener("click", () => deleteContact(contact.id));
      actions.append(edit, remove);
    }

    if (calledMarker) row.append(calledMarker);
    row.append(avatar, info, actions);
    card.append(row);
    if (page === "admin") card.append(createContactObservationEditor(contact, true));
    if (page === "user") {
      const voteControl = document.createElement("div");
      voteControl.className = "contact-vote-control";
      voteControl.setAttribute("role", "group");
      voteControl.setAttribute("aria-label", "Voto sobre " + contact.name);
      const voteLocked = Boolean(
        contact.attendance_voted_by &&
        contact.attendance_voted_by !== currentUser.id
      );
      [
        ["going", "Vou"],
        ["not_going", "Não vou"]
      ].forEach(([vote, label]) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "contact-vote-choice";
        if (contact.attendance_vote === vote) {
          button.classList.add("is-selected", vote === "going" ? "is-going" : "is-not-going");
        }
        button.textContent = label;
        button.disabled = voteLocked;
        button.setAttribute("aria-pressed", String(contact.attendance_vote === vote));
        button.addEventListener("click", () =>
          setContactAttendanceVote(
            contact,
            contact.attendance_vote === vote ? null : vote,
            voteControl
          )
        );
        voteControl.append(button);
      });
      if (voteLocked) {
        const lockNotice = document.createElement("span");
        lockNotice.className = "contact-vote-lock";
        lockNotice.textContent = contact.attendance_vote ? "Voto bloqueado" : "Voto reservado ao titular";
        voteControl.append(lockNotice);
      }
      card.append(voteControl);
    }
    if (contactActivity) card.append(contactActivity);
    groupList.append(card);
  });

  const count = document.querySelector("#contact-count");
  count.textContent = contacts.length === 0
    ? "Ainda sem contactos"
    : contacts.length + (contacts.length === 1 ? " contacto" : " contactos");
  empty.hidden = contacts.length > 0;
  noResults.hidden = contacts.length === 0 || filtered.length > 0;
  if (page === "user") {
    renderCallActivity();
    renderTopReminders();
  }
}

async function refreshContacts() {
  hide(pageError);
  const { data, error } = await supabase
    .from("contacts")
    .select("id, name, phone, contact_year, called_by_initial, called_by_user_id, called_by_person_id, attendance_vote, attendance_voted_by, observations, unanswered_call_streak")
    .order("contact_year", { ascending: true, nullsFirst: false })
    .order("name", { ascending: true });
  if (error) {
    console.error("Não foi possível carregar os contactos.", error);
    const schemaUpdateRequired = error.code === "PGRST204" || error.code === "42703";
    document.querySelector("#contact-count").textContent = schemaUpdateRequired
      ? "Atualização do Supabase necessária"
      : "Não foi possível carregar os contactos";
    showPageError(schemaUpdateRequired
      ? "Execute o supabase-schema.sql atualizado no Supabase para ativar votos, chamadas e observações partilhadas."
      : "Não foi possível carregar os contactos. Tente novamente mais tarde.");
    return false;
  }
  contacts = data;
  renderContacts();
  return true;
}

async function refreshCallers() {
  const { data, error } = await supabase.rpc("get_callers");
  if (error) {
    console.error("Não foi possível carregar as pessoas para atribuir chamadas.", error);
    callers = [];
    return false;
  }
  callers = data;
  return true;
}

async function refreshCallHistoryWindow() {
  const { error } = await supabase.rpc("refresh_call_history_window");
  if (error) {
    console.error("Não foi possível atualizar o histórico de chamadas.", error);
    showPageError("Não foi possível atualizar o histórico de chamadas. Execute o supabase-schema.sql atualizado.");
    return false;
  }
  return true;
}

async function setContactCallMark(contact, isCalled, selectedCallerId, checkbox, callerSelect) {
  checkbox.disabled = true;
  callerSelect.disabled = true;
  const { error } = await supabase.rpc("set_contact_call_mark", {
    target_contact_id: contact.id,
    is_called: isCalled,
    selected_caller_id: selectedCallerId
  });
  if (error) {
    console.error("Não foi possível guardar a marcação da chamada.", error);
    await refreshContacts();
    showPageError(error.code === "PGRST202"
      ? "Execute o supabase-schema.sql atualizado no Supabase para ativar a escolha de quem ligou."
      : error.message.includes("belongs to another user")
        ? "Esta marcação já pertence a outro utilizador e não pode ser alterada."
        : "Não foi possível guardar a marcação. Tente novamente.");
    return;
  }
  await refreshContacts();
}

async function setContactAttendanceVote(contact, vote, voteControl) {
  hide(pageError);
  voteControl.querySelectorAll("button").forEach((button) => {
    button.disabled = true;
  });
  const { error } = await supabase.rpc("set_contact_attendance_vote", {
    target_contact_id: contact.id,
    new_vote: vote
  });
  if (error) {
    console.error("Não foi possível guardar o voto do contacto.", error);
    await refreshContacts();
    showPageError(error.code === "PGRST202"
      ? "Execute o supabase-schema.sql atualizado no Supabase para ativar os votos."
      : error.message.includes("belongs to another user")
        ? "Este contacto já tem o voto de outro utilizador, que não pode ser alterado."
        : "Não foi possível guardar o voto. Tente novamente.");
    return;
  }
  await refreshContacts();
}

function formatDateTime(value) {
  return new Intl.DateTimeFormat("pt-PT", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function activityButton(label, className, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "activity-button" + (className ? " " + className : "");
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

function createContactObservationEditor(contact, collapsible = false) {
  const editor = document.createElement("div");
  editor.className = "contact-observation-editor";
  const label = document.createElement("label");
  label.className = "contact-observation-label";
  label.textContent = "Observações";
  const input = document.createElement("textarea");
  input.className = "contact-observation-input";
  input.maxLength = 2000;
  input.placeholder = "Escrever observações sobre " + contact.name;
  input.setAttribute("aria-label", "Observações sobre " + contact.name);
  input.value = contactObservationDrafts.has(contact.id)
    ? contactObservationDrafts.get(contact.id)
    : contact.observations || "";
  input.addEventListener("input", () => {
    contactObservationDrafts.set(contact.id, input.value);
  });
  label.append(input);
  const saveButton = activityButton("Guardar observações", "", () =>
    setContactObservation(contact.id, input.value, saveButton)
  );
  saveButton.classList.add("contact-observation-save");
  editor.append(label, saveButton);

  if (!collapsible) return editor;
  const details = document.createElement("details");
  details.className = "contact-observation-details";
  const summary = document.createElement("summary");
  summary.textContent = "Observações";
  details.append(summary, editor);
  return details;
}

async function startCall(contact, reminderId = null) {
  hide(pageError);
  const contactId = typeof contact.contact_name === "string" ? contact.contact_id : contact.id;
  const contactName = contact.contact_name || contact.name;
  const { data, error } = await supabase
    .from("call_logs")
    .insert({
      user_id: currentUser.id,
      contact_id: contactId,
      contact_name: contactName,
      phone: contact.phone
    })
    .select("id, user_id, contact_id, contact_name, phone, attempted_at, outcome, reminder_at, reminder_completed_at, note")
    .single();

  if (error) {
    console.error("Não foi possível registar a tentativa de chamada.", error);
    showPageError("A tentativa não foi registada. Verifique a ligação e tente novamente.");
    return;
  }

  callLogs.unshift(data);
  if (data.contact_id) expandedContactIds.add(data.contact_id);
  if (reminderId) {
    await completeReminder(reminderId, false);
  }
  renderCallActivity();
  renderTopReminders();
  window.location.href = "tel:" + contact.phone.replace(/[^\d+]/g, "");
}

async function refreshCallHistory(expandPendingCalls = false) {
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from("call_logs")
    .select("id, user_id, contact_id, contact_name, phone, attempted_at, outcome, reminder_at, reminder_completed_at, note")
    .gte("attempted_at", cutoff)
    .order("attempted_at", { ascending: false });

  if (error) {
    console.error("Não foi possível carregar o registo de chamadas.", error);
    showPageError("Não foi possível carregar o registo de chamadas. Tente novamente.");
    return false;
  }

  callLogs = data;
  if (expandPendingCalls) {
    callLogs.forEach((log) => {
      if (log.outcome === "calling" && log.contact_id) expandedContactIds.add(log.contact_id);
    });
  }
  renderCallActivity();
  renderTopReminders();
  return true;
}

function renderCallActivity() {
  if (page !== "user") return;
  const now = Date.now();
  const historyCutoff = now - 30 * 24 * 60 * 60 * 1000;
  document.querySelectorAll(".contact-activity").forEach((activity) => {
    const contactId = activity.dataset.contactId;
    const expanded = expandedContactIds.has(contactId);
    const toggle = activity.parentElement.querySelector(".contact-details-toggle");
    const indicator = toggle.querySelector(".contact-expand-icon");
    const contactName = toggle.querySelector(".contact-name").textContent;
    activity.hidden = !expanded;
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.setAttribute("aria-label", (expanded ? "Ocultar" : "Mostrar") + " detalhes do contacto " + contactName);
    indicator.textContent = expanded ? "−" : "+";
    if (!expanded) return;

    const contactLogs = callLogs.filter((log) =>
      log.contact_id === contactId && new Date(log.attempted_at).getTime() >= historyCutoff
    );
    activity.replaceChildren();

    const contact = contacts.find((item) => item.id === contactId);
    if (contact) {
      activity.append(createContactObservationEditor(contact));
      const outcomeControl = document.createElement("div");
      outcomeControl.className = "contact-call-outcome";
      if (contactLogs.some((log) => log.outcome === "calling")) {
        const noAnswer = activityButton("Não atendeu", "", () =>
          setContactCallOutcome(contact.id, "no_answer", outcomeControl)
        );
        outcomeControl.append(noAnswer);
      }
      if (outcomeControl.childElementCount > 0) activity.append(outcomeControl);
    }
  });
}

function renderTopReminders() {
  const panel = document.querySelector("#call-reminders");
  const list = document.querySelector("#call-reminder-list");
  if (!panel || !list) return;

  const now = Date.now();
  list.replaceChildren();
  callLogs
    .filter((log) => log.outcome === "no_answer" && !log.reminder_completed_at)
    .sort((a, b) => new Date(a.reminder_at) - new Date(b.reminder_at))
    .forEach((log) => {
      const item = document.createElement("article");
      item.className = "call-reminder-item";
      const copy = document.createElement("div");
      copy.className = "call-reminder-copy";
      const title = document.createElement("p");
      title.className = "call-reminder-title";
      title.textContent = log.contact_name;
      const note = document.createElement("p");
      note.className = "call-reminder-note";
      note.textContent = new Date(log.reminder_at).getTime() <= now
        ? "Já pode ligar novamente"
        : "Lembrete para " + formatDateTime(log.reminder_at);
      copy.append(title, note);

      const actions = document.createElement("div");
      actions.className = "call-reminder-actions";
      actions.append(
        activityButton("Ligar novamente", "primary", () => startCall(log, log.id)),
        activityButton("Concluir lembrete", "", () => completeReminder(log.id))
      );
      item.append(copy, actions);
      list.append(item);
    });

  contacts
    .filter((contact) => contact.unanswered_call_streak >= 3)
    .forEach((contact) => {
      const item = document.createElement("article");
      item.className = "call-reminder-item sms-suggestion";
      const copy = document.createElement("div");
      copy.className = "call-reminder-copy";
      const title = document.createElement("p");
      title.className = "call-reminder-title";
      title.textContent = contact.name;
      const note = document.createElement("p");
      note.className = "call-reminder-note";
      note.textContent = "3 chamadas seguidas sem resposta. Sugerimos enviar uma mensagem.";
      copy.append(title, note);

      const actions = document.createElement("div");
      actions.className = "call-reminder-actions";
      const sms = document.createElement("a");
      sms.className = "activity-button primary";
      sms.href = "sms:" + contact.phone.replace(/[^\d+]/g, "");
      sms.textContent = "Enviar SMS";
      const acknowledged = activityButton("Já enviei a mensagem", "", () =>
        acknowledgeSmsSuggestion(contact.id, acknowledged)
      );
      actions.append(sms, acknowledged);
      item.append(copy, actions);
      list.append(item);
    });

  panel.hidden = list.childElementCount === 0;
}

async function setContactObservation(contactId, observations, button) {
  hide(pageError);
  button.disabled = true;
  const { error } = await supabase.rpc("set_contact_observation", {
    target_contact_id: contactId,
    contact_observation: observations
  });
  if (error) {
    console.error("Não foi possível guardar as observações do contacto.", error);
    button.disabled = false;
    showPageError(error.code === "PGRST202"
      ? "Execute o supabase-schema.sql atualizado no Supabase para ativar as observações."
      : "Não foi possível guardar as observações. Tente novamente.");
    return;
  }
  if (contactObservationDrafts.get(contactId) === observations) {
    contactObservationDrafts.delete(contactId);
  }
  if (await refreshContacts()) showPageNotice("Observações guardadas.");
}

async function setContactCallOutcome(contactId, outcome, outcomeControl) {
  hide(pageError);
  outcomeControl.querySelectorAll("button").forEach((button) => {
    button.disabled = true;
  });
  const { error } = await supabase.rpc("set_contact_call_outcome", {
    target_contact_id: contactId,
    call_outcome: outcome
  });
  if (error) {
    console.error("Não foi possível guardar o resultado da chamada.", error);
    outcomeControl.querySelectorAll("button").forEach((button) => {
      button.disabled = false;
    });
    showPageError(error.code === "PGRST202"
      ? "Execute o supabase-schema.sql atualizado para ativar os lembretes de chamadas."
      : error.message.includes("Call not found")
        ? "Não foi encontrada uma chamada pendente para registar."
        : "Não foi possível guardar que não atendeu. Tente novamente.");
    return;
  }
  if (!await refreshCallHistory()) return;
  await refreshContacts();
}

async function completeReminder(callId, showNotice = true) {
  hide(pageError);
  const { error } = await supabase.rpc("complete_call_reminder", {
    target_call_id: callId
  });
  if (error) {
    console.error("Não foi possível concluir o lembrete.", error);
    showPageError("Não foi possível concluir o lembrete. Tente novamente.");
    return false;
  }
  if (!await refreshCallHistory()) return false;
  if (showNotice) showPageNotice("Lembrete concluído.");
  return true;
}

async function acknowledgeSmsSuggestion(contactId, button) {
  hide(pageError);
  button.disabled = true;
  const { error } = await supabase.rpc("acknowledge_contact_sms_suggestion", {
    target_contact_id: contactId
  });
  if (error) {
    console.error("Não foi possível dispensar a sugestão de SMS.", error);
    button.disabled = false;
    showPageError(error.code === "PGRST202"
      ? "Execute o supabase-schema.sql atualizado para ativar as sugestões de SMS."
      : "Não foi possível registar que a mensagem foi enviada. Tente novamente.");
    return;
  }
  if (await refreshContacts()) showPageNotice("Sugestão de mensagem concluída.");
}

function setupAdmin() {
  const form = document.querySelector("#contact-form");
  const nameInput = document.querySelector("#contact-name");
  const phoneInput = document.querySelector("#contact-phone");
  const yearInput = document.querySelector("#contact-year");
  const idInput = document.querySelector("#contact-id");
  const formError = document.querySelector("#contact-form-error");

  function openForm(contact) {
    form.hidden = false;
    hide(formError);
    idInput.value = contact ? contact.id : "";
    nameInput.value = contact ? contact.name : "";
    phoneInput.value = contact ? contact.phone : "";
    yearInput.value = contact ? contact.contact_year ?? "" : "";
    document.querySelector("#contact-form-title").textContent = contact ? "Editar contacto" : "Novo contacto";
    form.querySelector(".save-button").textContent = contact ? "Guardar alterações" : "Guardar contacto";
    nameInput.focus();
  }

  function closeForm() {
    form.hidden = true;
    form.reset();
    hide(formError);
  }

  document.querySelector("#show-form").addEventListener("click", () => openForm(null));
  document.querySelector("#empty-add").addEventListener("click", () => openForm(null));
  document.querySelector("#hide-form").addEventListener("click", closeForm);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    hide(formError);
    const name = nameInput.value.trim().replace(/\s+/g, " ");
    const phone = phoneInput.value.trim();
    const digits = phone.replace(/\D/g, "");
    const contactYear = yearInput.valueAsNumber;
    if (!name) {
      show(formError, "Introduza o nome do contacto.");
      nameInput.focus();
      return;
    }
    if (digits.length < 3 || !/^[+\d\s().-]+$/.test(phone)) {
      show(formError, "Introduza um número de telemóvel válido.");
      phoneInput.focus();
      return;
    }
    if (!Number.isInteger(contactYear) || contactYear < 1 || contactYear > 9999) {
      show(formError, "Introduza um ano válido.");
      yearInput.focus();
      return;
    }

    const contactId = idInput.value;
    const request = contactId
      ? supabase.from("contacts").update({ name, phone, contact_year: contactYear }).eq("id", contactId)
      : supabase.from("contacts").insert({ name, phone, contact_year: contactYear, created_by: currentUser.id });
    const { error } = await request;
    if (error) {
      console.error("Não foi possível guardar o contacto.", error);
      show(formError, "Não foi possível guardar. Verifique os dados e tente novamente.");
      return;
    }
    closeForm();
    await refreshContacts();
    showPageNotice(contactId ? "Contacto atualizado." : "Contacto adicionado.");
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !form.hidden) closeForm();
  });
}

function editContact(contact) {
  document.querySelector("#contact-id").value = contact.id;
  document.querySelector("#contact-name").value = contact.name;
  document.querySelector("#contact-phone").value = contact.phone;
  document.querySelector("#contact-year").value = contact.contact_year ?? "";
  document.querySelector("#contact-form-title").textContent = "Editar contacto";
  document.querySelector("#contact-form .save-button").textContent = "Guardar alterações";
  document.querySelector("#contact-form").hidden = false;
  document.querySelector("#contact-name").focus();
}

async function deleteContact(id) {
  if (!window.confirm("Quer mesmo apagar este contacto?")) return;
  const { error } = await supabase.from("contacts").delete().eq("id", id);
  if (error) {
    console.error("Não foi possível apagar o contacto.", error);
    showPageError("Não foi possível apagar o contacto. Tente novamente.");
    return;
  }
  await refreshContacts();
  showPageNotice("Contacto apagado.");
}

initialize();
